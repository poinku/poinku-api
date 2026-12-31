import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { getCustomerSession } from '@/lib/customer-auth';
import { normalizePhoneNumber } from '@/lib/fonnte';
import { issueOtpCode } from '@/lib/otp';

export async function POST(req: NextRequest) {
  try {
    const session = await getCustomerSession();
    if (!session) {
      return NextResponse.json({ error: 'Silakan masuk terlebih dahulu.' }, { status: 401 });
    }

    const body = await req.json();
    const rawPhone = typeof body?.phone === 'string' ? body.phone : '';
    const digitsOnly = rawPhone.replace(/[^0-9]/g, '');
    if (digitsOnly.length < 8) {
      return NextResponse.json(
        { error: 'Nomor WhatsApp tidak valid (minimal 8 digit).' },
        { status: 400 }
      );
    }

    const normalizedPhone = normalizePhoneNumber(rawPhone);

    const existingLink = await prisma.customerPhoneLink.findUnique({
      where: { phone: normalizedPhone },
    });

    if (existingLink) {
      if (existingLink.accountId === session.account.id) {
        return NextResponse.json(
          { error: 'Nomor WhatsApp ini sudah terhubung ke akun Anda.' },
          { status: 409 }
        );
      }
      return NextResponse.json(
        { error: 'Nomor WhatsApp ini sudah terhubung ke akun lain.' },
        { status: 409 }
      );
    }

    const otpResult = await issueOtpCode({
      channel: 'WHATSAPP',
      target: normalizedPhone,
      purpose: 'BIND_PHONE',
      accountId: session.account.id,
    });

    if (!otpResult.success) {
      return NextResponse.json(
        { error: otpResult.error || 'Gagal mengirim kode verifikasi ke WhatsApp.' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      phone: normalizedPhone,
      simulatedCode: otpResult.simulatedCode,
    });
  } catch (error: unknown) {
    console.error('Request bind phone OTP error:', error);
    return NextResponse.json(
      { error: 'Gagal mengirim kode verifikasi WhatsApp.' },
      { status: 500 }
    );
  }
}
