import { NextRequest, NextResponse } from 'next/server';
import { isValidEmail, normalizeEmail } from '@/lib/customer-auth';
import { normalizePhoneNumber } from '@/lib/fonnte';
import { issueOtpCode, type OtpChannel } from '@/lib/otp';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const channel = body?.channel === 'WHATSAPP' ? 'WHATSAPP' : 'EMAIL';
    const rawTarget = typeof body?.target === 'string' ? body.target : '';

    let normalizedTarget = '';
    if (channel === 'EMAIL') {
      normalizedTarget = normalizeEmail(rawTarget);
      if (!normalizedTarget || !isValidEmail(normalizedTarget)) {
        return NextResponse.json(
          { error: 'Format alamat email tidak valid.' },
          { status: 400 }
        );
      }
    } else {
      const digitsOnly = rawTarget.replace(/[^0-9]/g, '');
      if (digitsOnly.length < 8) {
        return NextResponse.json(
          { error: 'Nomor WhatsApp tidak valid (minimal 8 digit).' },
          { status: 400 }
        );
      }
      normalizedTarget = normalizePhoneNumber(rawTarget);
    }

    const result = await issueOtpCode({
      channel: channel as OtpChannel,
      target: normalizedTarget,
      purpose: 'LOGIN',
    });

    if (!result.success) {
      return NextResponse.json(
        { error: result.error || 'Gagal mengirim kode verifikasi.' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      channel,
      target: normalizedTarget,
      simulatedCode: result.simulatedCode,
    });
  } catch (error: unknown) {
    console.error('Request login OTP error:', error);
    return NextResponse.json(
      { error: 'Gagal meminta kode verifikasi.' },
      { status: 500 }
    );
  }
}
