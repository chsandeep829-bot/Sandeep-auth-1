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

function sanitizeVar(input: string | undefined, fallback = '', maxLen = 4000): string {
  const cleaned = (input ?? fallback).replace(/[\r\n]+/g, ' ').trim();
  return cleaned.slice(0, maxLen);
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
  const name = sanitizeVar(params.recipientName, 'Developer', 120);
  const project = sanitizeVar(params.projectName, 'Sandeep Auth', 120);
  const detail = sanitizeVar(params.detail, 'Account security notification', 1000);
  const ip = sanitizeVar(params.ipAddress, 'Unknown IP', 80);
  const rawActionUrl =
    params.actionUrl && /^https?:\/\//i.test(params.actionUrl) ? params.actionUrl.trim() : OFFICIAL_DOMAIN;

  const escName = escapeHtml(name);
  const escProject = escapeHtml(project);
  const escDetail = escapeHtml(detail);
  const escIp = escapeHtml(ip);
  const safeUrl = escapeHtml(rawActionUrl);

  const specs: Record<
    EmailTemplateType,
    {
      subject: string;
      heading: string;
      body: string;
      ctaLabel: string;
    }
  > = {
    welcome: {
      subject: 'Welcome to Sandeep Auth — Your Developer Account is Ready',
      heading: `Welcome to Sandeep Auth, ${escName}`,
      body: `Your developer account on ${OFFICIAL_DOMAIN} is active. Create your first project, generate scoped API keys, and integrate authentication into your stack in minutes.`,
      ctaLabel: 'Open Developer Console',
    },
    verify_email: {
      subject: `Verify your email address — ${project}`,
      heading: 'Confirm your email address',
      body: `Hi ${escName}, please verify your email address for ${escProject}. This single-use verification link expires in 30 minutes.`,
      ctaLabel: 'Verify Email Address',
    },
    reset_password: {
      subject: `Reset your password — ${project}`,
      heading: 'Password reset request',
      body: `Hi ${escName}, we received a request to reset the password for your ${escProject} account. This single-use link expires in 15 minutes.`,
      ctaLabel: 'Reset Password',
    },
    login_notification: {
      subject: 'New sign-in detected — Sandeep Auth',
      heading: 'New session started',
      body: `Hi ${escName}, a sign-in to your Sandeep Auth account occurred from ${escIp}. Context: ${escDetail}`,
      ctaLabel: 'Review Active Sessions',
    },
    security_alert: {
      subject: `Security Alert — ${project}`,
      heading: 'Important security notification',
      body: `Hi ${escName}, ${escDetail}`,
      ctaLabel: 'Review Audit Logs',
    },
    project_invitation: {
      subject: `You were invited to ${project} — Sandeep Auth`,
      heading: `Collaborate on ${escProject}`,
      body: `Hi ${escName}, you have been invited to join ${escProject} on Sandeep Auth by Sandeep Developments.`,
      ctaLabel: 'Accept Invitation',
    },
    usage_notification: {
      subject: `Usage Notice for ${project} — Sandeep Auth`,
      heading: 'Monthly quota threshold notice',
      body: `Hi ${escName}, ${escDetail}`,
      ctaLabel: 'View Usage & Billing',
    },
  };

  const s = specs[template];
  const html = `<!doctype html>
<html>
<body style="margin:0;padding:32px 16px;background:#0f172a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#e2e8f0;">
  <div style="max-width:560px;margin:0 auto;background:#1e293b;border:1px solid #334155;border-radius:12px;overflow:hidden;">
    <div style="padding:24px 28px;border-bottom:1px solid #334155;background:#0f172a;">
      <span style="font-size:18px;font-weight:700;letter-spacing:-0.02em;color:#ffffff;">SANDEEP AUTH</span>
      <span style="float:right;font-size:12px;color:#94a3b8;">Sandeep Developments</span>
    </div>
    <div style="padding:28px;">
      <h1 style="margin:0 0 12px;font-size:20px;font-weight:700;color:#ffffff;">${s.heading}</h1>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#cbd5e1;">${s.body}</p>
      <a href="${safeUrl}" style="display:inline-block;padding:12px 22px;background:#2563eb;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;border-radius:8px;">${s.ctaLabel}</a>
    </div>
    <div style="padding:18px 28px;border-top:1px solid #334155;font-size:12px;color:#94a3b8;">
      Sent by Sandeep Auth · Sandeep Developments · ${OFFICIAL_DOMAIN}
    </div>
  </div>
</body>
</html>`;

  const text = `${s.heading}\n\n${s.body}\n\n${s.ctaLabel}: ${rawActionUrl}\n\n-- Sandeep Auth by Sandeep Developments (${OFFICIAL_DOMAIN})`;

  return {
    subject: s.subject,
    html,
    text,
  };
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
  provider: 'gmail_workspace';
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

  // No active Gmail Workspace OAuth token supplied — record truthfully without simulating delivery
  await logEmailDelivery(db, {
    ...params,
    subject: rendered.subject,
    provider: 'gmail_workspace',
    status: 'unconfigured',
    errorMessage: 'Connect Gmail Workspace (gmail_workspace) in the Console to send transactional emails.',
  });
  return {
    delivered: false,
    provider: 'gmail_workspace',
    status: 'unconfigured',
    error: 'Connect Gmail Workspace (gmail_workspace) to dispatch transactional emails.',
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
    provider: 'gmail_workspace';
    status: 'sent' | 'failed' | 'unconfigured';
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
