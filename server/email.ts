import type { Client } from '@libsql/client';
import { executeSql } from './db.ts';
import { generateId, OFFICIAL_DOMAIN } from './security.ts';

export type EmailTemplateType =
  | 'welcome'
  | 'verify_email'
  | 'reset_password'
  | 'login_notification'
  | 'security_alert'
  | 'project_invitation'
  | 'usage_notification';

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderEmailTemplate(
  template: EmailTemplateType,
  params: {
    recipientName?: string;
    actionUrl?: string;
    projectName?: string;
    detail?: string;
    ipAddress?: string;
  }
): RenderedEmail {
  const name = escapeHtml(params.recipientName || 'Developer');
  const project = escapeHtml(params.projectName || 'Sandeep Auth');
  const detail = escapeHtml(params.detail || '');
  const ip = escapeHtml(params.ipAddress || 'Unknown IP');
  const rawActionUrl = params.actionUrl && /^https?:\/\//i.test(params.actionUrl)
    ? params.actionUrl
    : OFFICIAL_DOMAIN;
  const safeUrl = escapeHtml(rawActionUrl);

  const templates: Record<EmailTemplateType, { subject: string; heading: string; body: string; ctaLabel?: string }> = {
    welcome: {
      subject: 'Welcome to Sandeep Auth — Your Developer Account is Ready',
      heading: `Welcome to Sandeep Auth, ${name}`,
      body: `Your developer account on ${OFFICIAL_DOMAIN} is active. Create your first project, generate scoped API keys, and integrate authentication into your stack in minutes.`,
      ctaLabel: 'Open Developer Console',
    },
    verify_email: {
      subject: 'Verify your email address — Sandeep Auth',
      heading: 'Confirm your email address',
      body: `Hi ${name}, please verify your email address for ${project}. This single-use verification link expires in 30 minutes.`,
      ctaLabel: 'Verify Email Address',
    },
    reset_password: {
      subject: 'Reset your password — Sandeep Auth',
      heading: 'Password reset request',
      body: `We received a request to reset the password for your ${project} account. This single-use link expires in 15 minutes. If you did not request this, ignore this email.`,
      ctaLabel: 'Reset Password',
    },
    login_notification: {
      subject: 'New sign-in detected — Sandeep Auth',
      heading: 'New session started',
      body: `A sign-in to your Sandeep Auth account occurred from ${ip}. ${detail ? `Context: ${detail}` : ''}`,
      ctaLabel: 'Review Active Sessions',
    },
    security_alert: {
      subject: 'Security Alert — Sandeep Auth',
      heading: 'Important security notification',
      body: detail || 'A sensitive security configuration change (API key creation, revocation, or password update) occurred on your account.',
      ctaLabel: 'Review Audit Logs',
    },
    project_invitation: {
      subject: `You were invited to ${project} — Sandeep Auth`,
      heading: `Collaborate on ${project}`,
      body: `You have been invited to join ${project} on Sandeep Auth by Sandeep Developments.`,
      ctaLabel: 'Accept Invitation',
    },
    usage_notification: {
      subject: `Usage Notice for ${project} — Sandeep Auth`,
      heading: 'Monthly quota threshold notice',
      body: detail || `Your project ${project} has reached 80% of its monthly authentication request allowance.`,
      ctaLabel: 'View Usage & Billing',
    },
  };

  const t = templates[template];
  const html = `<!doctype html>
<html>
<body style="margin:0;padding:32px 16px;background:#0f172a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#e2e8f0;">
  <div style="max-width:560px;margin:0 auto;background:#1e293b;border:1px solid #334155;border-radius:12px;overflow:hidden;">
    <div style="padding:24px 28px;border-bottom:1px solid #334155;background:#0f172a;">
      <span style="font-size:18px;font-weight:700;letter-spacing:-0.02em;color:#ffffff;">SANDEEP AUTH</span>
      <span style="float:right;font-size:12px;color:#94a3b8;">Sandeep Developments</span>
    </div>
    <div style="padding:28px;">
      <h1 style="margin:0 0 12px;font-size:20px;font-weight:700;color:#ffffff;">${t.heading}</h1>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#cbd5e1;">${t.body}</p>
      ${t.ctaLabel ? `<a href="${safeUrl}" style="display:inline-block;padding:12px 22px;background:#2563eb;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;border-radius:8px;">${t.ctaLabel}</a>` : ''}
    </div>
    <div style="padding:18px 28px;border-top:1px solid #334155;font-size:12px;color:#94a3b8;">
      Sent by Sandeep Auth · Sandeep Developments · ${OFFICIAL_DOMAIN}
    </div>
  </div>
</body>
</html>`;

  const text = `${t.heading}\n\n${t.body}\n\n${t.ctaLabel ? `${t.ctaLabel}: ${rawActionUrl}\n\n` : ''}-- Sandeep Auth by Sandeep Developments (${OFFICIAL_DOMAIN})`;

  return { subject: t.subject, html, text };
}

export async function dispatchTransactionalEmail(
  db: Client,
  params: {
    accountId?: string | null;
    projectId?: string | null;
    recipientEmail: string;
    templateType: EmailTemplateType;
    recipientName?: string;
    actionUrl?: string;
    projectName?: string;
    detail?: string;
    ipAddress?: string;
    gmailAccessToken?: string;
  }
): Promise<{
  delivered: boolean;
  provider: string;
  status: 'sent' | 'failed' | 'unconfigured';
  messageId?: string;
  error?: string;
}> {
  const rendered = renderEmailTemplate(params.templateType, {
    recipientName: params.recipientName,
    actionUrl: params.actionUrl,
    projectName: params.projectName,
    detail: params.detail,
    ipAddress: params.ipAddress,
  });

  // 1. Try caller's connected Gmail Workspace OAuth token if provided
  if (params.gmailAccessToken) {
    try {
      const rawMime = [
        `To: ${params.recipientEmail}`,
        `Subject: =?UTF-8?B?${Buffer.from(rendered.subject).toString('base64')}?=`,
        'MIME-Version: 1.0',
        'Content-Type: text/html; charset="UTF-8"',
        '',
        rendered.html,
      ].join('\r\n');

      const encodedMessage = Buffer.from(rawMime)
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');

      const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${params.gmailAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ raw: encodedMessage }),
      });

      const body = (await res.json()) as { id?: string; error?: { message?: string } };
      if (res.ok && body.id) {
        await logEmailDelivery(db, {
          ...params,
          subject: rendered.subject,
          provider: 'gmail_workspace',
          status: 'sent',
          providerMessageId: body.id,
        });
        return { delivered: true, provider: 'gmail_workspace', status: 'sent', messageId: body.id };
      }

      const errMsg = body.error?.message || `Gmail API returned HTTP ${res.status}`;
      await logEmailDelivery(db, {
        ...params,
        subject: rendered.subject,
        provider: 'gmail_workspace',
        status: 'failed',
        errorMessage: errMsg,
      });
      return { delivered: false, provider: 'gmail_workspace', status: 'failed', error: errMsg };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gmail dispatch error';
      await logEmailDelivery(db, {
        ...params,
        subject: rendered.subject,
        provider: 'gmail_workspace',
        status: 'failed',
        errorMessage: msg,
      });
      return { delivered: false, provider: 'gmail_workspace', status: 'failed', error: msg };
    }
  }

  // 2. Try Resend if configured via RESEND_API_KEY
  const resendKey = process.env.RESEND_API_KEY?.trim();
  const resendFrom = process.env.RESEND_FROM_EMAIL?.trim() || 'Sandeep Auth <noreply@auth.s-d.us.ci>';
  if (resendKey) {
    let lastError = 'Unknown provider error';
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${resendKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: resendFrom,
            to: [params.recipientEmail],
            subject: rendered.subject,
            html: rendered.html,
            text: rendered.text,
          }),
        });
        const data = (await res.json()) as { id?: string; message?: string };
        if (res.ok && data.id) {
          await logEmailDelivery(db, {
            ...params,
            subject: rendered.subject,
            provider: 'resend',
            status: 'sent',
            providerMessageId: data.id,
          });
          return { delivered: true, provider: 'resend', status: 'sent', messageId: data.id };
        }
        lastError = data.message || `Resend returned HTTP ${res.status}`;
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Network error';
      }
    }
    await logEmailDelivery(db, {
      ...params,
      subject: rendered.subject,
      provider: 'resend',
      status: 'failed',
      errorMessage: lastError,
    });
    return { delivered: false, provider: 'resend', status: 'failed', error: lastError };
  }

  // 3. No live email provider configured — truthfully record unconfigured status (never fake delivery)
  await logEmailDelivery(db, {
    ...params,
    subject: rendered.subject,
    provider: 'none_configured',
    status: 'unconfigured',
    errorMessage: 'Connect Gmail Workspace or configure RESEND_API_KEY to dispatch live transactional emails.',
  });
  return {
    delivered: false,
    provider: 'none_configured',
    status: 'unconfigured',
    error: 'No live email provider is active. Connect Gmail in the console or set RESEND_API_KEY.',
  };
}

async function logEmailDelivery(
  db: Client,
  params: {
    accountId?: string | null;
    projectId?: string | null;
    recipientEmail: string;
    templateType: EmailTemplateType;
    subject: string;
    provider: string;
    status: 'sent' | 'failed' | 'queued' | 'unconfigured';
    providerMessageId?: string;
    errorMessage?: string;
  }
) {
  await executeSql(
    db,
    `INSERT INTO email_delivery_logs (id, account_id, project_id, recipient_email, template_type, subject, provider, status, provider_message_id, error_message, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      generateId('eml'),
      params.accountId ?? null,
      params.projectId ?? null,
      params.recipientEmail,
      params.templateType,
      params.subject,
      params.provider,
      params.status,
      params.providerMessageId ?? null,
      params.errorMessage ?? null,
      new Date().toISOString(),
    ]
  );
}
