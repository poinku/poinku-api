import crypto from 'crypto';
import prisma from './prisma';
import { sendWhatsAppMessage, formatPhoneForDisplay } from './fonnte';
import { isEmailProviderConfigured, sendEmailMessage } from './email';

export type OtpChannel = 'EMAIL' | 'WHATSAPP';
export type OtpPurpose = 'LOGIN' | 'BIND_PHONE' | 'BIND_EMAIL';

const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes

export async function issueOtpCode({
  channel,
  target,
  purpose,
  accountId,
}: {
  channel: OtpChannel;
  target: string;
  purpose: OtpPurpose;
  accountId?: string;
}): Promise<{ success: boolean; simulatedCode?: string; error?: string }> {
  const code = crypto.randomInt(100000, 999999).toString();
  const expiresAt = new Date(Date.now() + OTP_TTL_MS);

  // Invalidate any previous unused codes for the same target & purpose
  await prisma.verificationCode.updateMany({
    where: {
      channel,
      target,
      purpose,
      usedAt: null,
    },
    data: {
      usedAt: new Date(),
    },
  });

  await prisma.verificationCode.create({
    data: {
      channel,
      target,
      purpose,
      code,
      accountId: accountId ?? null,
      expiresAt,
    },
  });

  if (channel === 'WHATSAPP') {
    const displayPhone = formatPhoneForDisplay(target);
    const actionLabel =
      purpose === 'LOGIN'
        ? 'masuk ke Portal Member Poinku'
        : 'menghubungkan nomor WhatsApp ke akun Poinku';
    const message =
      `🔐 *Kode Verifikasi Poinku: ${code}*\n\n` +
      `Gunakan kode ini untuk ${actionLabel} (${displayPhone}).\n` +
      `Kode berlaku selama 10 menit. Jangan bagikan kode ini kepada siapa pun.`;

    const waResult = await sendWhatsAppMessage({
      phone: target,
      message,
    });

    if (!waResult.success) {
      return { success: false, error: waResult.error || 'Gagal mengirim OTP ke WhatsApp.' };
    }

    const isFonnteConfigured = Boolean(
      process.env.FONNTE_DEFAULT_TOKEN && process.env.FONNTE_DEFAULT_TOKEN.trim() !== ''
    );
    return {
      success: true,
      simulatedCode: isFonnteConfigured ? undefined : code,
    };
  }

  // EMAIL channel
  const actionLabel =
    purpose === 'LOGIN'
      ? 'masuk ke Portal Member Poinku'
      : 'menghubungkan alamat email ke akun Poinku';
  const emailResult = await sendEmailMessage({
    to: target,
    subject: `Kode Verifikasi Poinku: ${code}`,
    text:
      `Halo,\n\n` +
      `Kode verifikasi Anda untuk ${actionLabel} adalah: ${code}\n\n` +
      `Kode berlaku selama 10 menit. Jangan bagikan kode ini kepada siapa pun.\n\n` +
      `Terima kasih,\nPoinku`,
  });

  if (!emailResult.success) {
    return { success: false, error: emailResult.error || 'Gagal mengirim OTP ke email.' };
  }

  return {
    success: true,
    simulatedCode: isEmailProviderConfigured() ? undefined : code,
  };
}

export async function verifyOtpCode({
  channel,
  target,
  purpose,
  code,
  accountId,
}: {
  channel: OtpChannel;
  target: string;
  purpose: OtpPurpose;
  code: string;
  accountId?: string;
}): Promise<{ valid: boolean; error?: string }> {
  const trimmedCode = code.trim();
  if (!/^\d{6}$/.test(trimmedCode)) {
    return { valid: false, error: 'Kode verifikasi harus 6 digit angka.' };
  }

  const record = await prisma.verificationCode.findFirst({
    where: {
      channel,
      target,
      purpose,
      code: trimmedCode,
      usedAt: null,
      ...(accountId ? { accountId } : {}),
    },
    orderBy: { createdAt: 'desc' },
  });

  if (!record) {
    return { valid: false, error: 'Kode verifikasi tidak valid.' };
  }

  if (record.expiresAt <= new Date()) {
    return { valid: false, error: 'Kode verifikasi sudah kedaluwarsa. Minta kode baru.' };
  }

  await prisma.verificationCode.update({
    where: { id: record.id },
    data: { usedAt: new Date() },
  });

  return { valid: true };
}
