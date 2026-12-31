import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  CUSTOMER_SESSION_COOKIE,
  createCustomerSession,
  getCustomerAccountOverview,
  isValidEmail,
  normalizeEmail,
} from '@/lib/customer-auth';
import { normalizePhoneNumber } from '@/lib/fonnte';
import { verifyOtpCode, type OtpChannel } from '@/lib/otp';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const channel: OtpChannel = body?.channel === 'WHATSAPP' ? 'WHATSAPP' : 'EMAIL';
    const rawTarget = typeof body?.target === 'string' ? body.target : '';
    const code = typeof body?.code === 'string' ? body.code : '';
    const rawName = typeof body?.name === 'string' ? body.name.trim() : '';

    let normalizedTarget = '';
    if (channel === 'EMAIL') {
      normalizedTarget = normalizeEmail(rawTarget);
      if (!normalizedTarget || !isValidEmail(normalizedTarget)) {
        return NextResponse.json({ error: 'Format email tidak valid.' }, { status: 400 });
      }
    } else {
      const digitsOnly = rawTarget.replace(/[^0-9]/g, '');
      if (digitsOnly.length < 8) {
        return NextResponse.json({ error: 'Nomor WhatsApp tidak valid.' }, { status: 400 });
      }
      normalizedTarget = normalizePhoneNumber(rawTarget);
    }

    const verification = await verifyOtpCode({
      channel,
      target: normalizedTarget,
      purpose: 'LOGIN',
      code,
    });

    if (!verification.valid) {
      return NextResponse.json(
        { error: verification.error || 'Kode verifikasi salah.' },
        { status: 400 }
      );
    }

    let accountId: string;
    let isNewAccount = false;
    const now = new Date();

    if (channel === 'EMAIL') {
      let existing = await prisma.customerAccount.findUnique({
        where: { email: normalizedTarget },
      });

      if (!existing) {
        isNewAccount = true;
        existing = await prisma.customerAccount.create({
          data: {
            email: normalizedTarget,
            emailVerifiedAt: now,
            name: rawName || null,
          },
        });
      } else {
        existing = await prisma.customerAccount.update({
          where: { id: existing.id },
          data: {
            emailVerifiedAt: existing.emailVerifiedAt ?? now,
            name: rawName && !existing.name ? rawName : undefined,
          },
        });
      }
      accountId = existing.id;
    } else {
      const existingLink = await prisma.customerPhoneLink.findUnique({
        where: { phone: normalizedTarget },
        include: { account: true },
      });

      if (existingLink) {
        if (!existingLink.verifiedAt) {
          await prisma.customerPhoneLink.update({
            where: { id: existingLink.id },
            data: { verifiedAt: now },
          });
        }
        if (rawName && !existingLink.account.name) {
          await prisma.customerAccount.update({
            where: { id: existingLink.accountId },
            data: { name: rawName },
          });
        }
        accountId = existingLink.accountId;
      } else {
        isNewAccount = true;
        const created = await prisma.customerAccount.create({
          data: {
            name: rawName || null,
            phoneLinks: {
              create: {
                phone: normalizedTarget,
                verifiedAt: now,
              },
            },
          },
        });
        accountId = created.id;
      }
    }

    const { token, expiresAt } = await createCustomerSession(accountId);
    const overview = await getCustomerAccountOverview(accountId);

    const response = NextResponse.json({
      success: true,
      token,
      expiresAt: expiresAt.toISOString(),
      isNewAccount,
      overview,
    });

    response.cookies.set(CUSTOMER_SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      expires: expiresAt,
      secure: process.env.NODE_ENV === 'production',
    });

    return response;
  } catch (error: unknown) {
    console.error('Verify login OTP error:', error);
    return NextResponse.json(
      { error: 'Gagal memverifikasi kode masuk.' },
      { status: 500 }
    );
  }
}
