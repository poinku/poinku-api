export interface SendEmailParams {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export function isEmailProviderConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.RESEND_API_KEY.trim() !== '');
}

export async function sendEmailMessage({
  to,
  subject,
  text,
  html,
}: SendEmailParams): Promise<{ success: boolean; simulated: boolean; error?: string }> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim() || 'Poinku <noreply@poinku.local>';

  if (!apiKey) {
    console.log('\n========================================');
    console.log('📧 [SIMULATED EMAIL]');
    console.log(`To: ${to}`);
    console.log(`Subject: ${subject}`);
    console.log(`Body:\n${text}`);
    console.log('========================================\n');
    return { success: true, simulated: true };
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject,
        text,
        html: html || text.replace(/\n/g, '<br/>'),
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error('Resend API error:', errText);
      return { success: false, simulated: false, error: 'Gagal mengirim email.' };
    }

    return { success: true, simulated: false };
  } catch (err) {
    console.error('Email send network error:', err);
    return { success: false, simulated: false, error: 'Gagal mengirim email.' };
  }
}
