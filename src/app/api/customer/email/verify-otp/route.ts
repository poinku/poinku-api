import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  getCustomerAccountOverview,
  getCustomerSession,
  isValidEmail,
  normalizeEmail,
} from '@/lib/customer-auth';
import { verifyOtpCode } from '@/lib/otp';

export async function POST(req: NextRequest) {
  try {
    const session = await getCustomerSession();
    if (!session) {
      return NextResponse.json({ error: 'Silakan masuk terlebih dahulu.' }, { status: 401 });
    }

    const body = await req.json();
    const rawEmail = typeof body?.email === 'string' ? body.email : '';
    const code = typeof body?.code === 'string' ? body.code : '';
    const email = normalizeEmail(rawEmail);

    if (!email || !isValidEmail(email)) {
      return NextResponse.json({ error: 'Format email tidak valid.' }, { status: 400 });
    }

    const verification = await verifyOtpCode({
      channel: 'EMAIL',
      target: email,
      purpose: 'BIND_EMAIL',
      code,
      accountId: session.account.id,
    });

    if (!verification.valid) {
      return NextResponse.json(
        { error: verification.error || 'Kode verifikasi salah.' },
        { status: 400 }
      );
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

    await prisma.customerAccount.update({
      where: { id: session.account.id },
      data: {
        email,
        emailVerifiedAt: new Date(),
      },
    });

    const overview = await getCustomerAccountOverview(session.account.id);

    return NextResponse.json({
      success: true,
      overview,
    });
  } catch (error: unknown) {
    console.error('Verify bind email OTP error:', error);
    return NextResponse.json(
      { error: 'Gagal memverifikasi email.' },
      { status: 500 }
    );
  }
}
