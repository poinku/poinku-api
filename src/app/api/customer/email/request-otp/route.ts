import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  getCustomerSession,
  isValidEmail,
  normalizeEmail,
} from '@/lib/customer-auth';
import { issueOtpCode } from '@/lib/otp';

export async function POST(req: NextRequest) {
  try {
    const session = await getCustomerSession();
    if (!session) {
      return NextResponse.json({ error: 'Silakan masuk terlebih dahulu.' }, { status: 401 });
    }

    const body = await req.json();
    const rawEmail = typeof body?.email === 'string' ? body.email : '';
    const email = normalizeEmail(rawEmail);

    if (!email || !isValidEmail(email)) {
      return NextResponse.json({ error: 'Format email tidak valid.' }, { status: 400 });
    }

    const existingAccount = await prisma.customerAccount.findUnique({
      where: { email },
    });

    if (existingAccount && existingAccount.id !== session.account.id) {
      return NextResponse.json(
        { error: 'Alamat email ini sudah digunakan oleh akun lain.' },
        { status: 409 }
      );
    }

    const otpResult = await issueOtpCode({
      channel: 'EMAIL',
      target: email,
      purpose: 'BIND_EMAIL',
      accountId: session.account.id,
    });

    if (!otpResult.success) {
      return NextResponse.json(
        { error: otpResult.error || 'Gagal mengirim kode verifikasi ke email.' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      email,
      simulatedCode: otpResult.simulatedCode,
    });
  } catch (error: unknown) {
    console.error('Request bind email OTP error:', error);
    return NextResponse.json(
      { error: 'Gagal mengirim kode verifikasi email.' },
      { status: 500 }
    );
  }
}
