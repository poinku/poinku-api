import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { isValidEmail, normalizeEmail } from '@/lib/customer-auth';
import {
  MERCHANT_SESSION_COOKIE,
  createMerchantSession,
  getMerchantAccountStores,
  verifyPassword,
} from '@/lib/merchant-auth';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const email = normalizeEmail(typeof body?.email === 'string' ? body.email : '');
    const password = typeof body?.password === 'string' ? body.password : '';

    if (!email || !isValidEmail(email) || !password) {
      return NextResponse.json(
        { error: 'Email and password are required.' },
        { status: 400 }
      );
    }

    const account = await prisma.merchantAccount.findUnique({ where: { email } });
    if (!account) {
      return NextResponse.json(
        { error: 'Invalid email or password.' },
        { status: 401 }
      );
    }
    if (!account.passwordHash) {
      return NextResponse.json(
        { error: 'This account uses Google Sign-In. Please continue with Google.' },
        { status: 401 }
      );
    }
    if (!verifyPassword(password, account.passwordHash)) {
      return NextResponse.json(
        { error: 'Invalid email or password.' },
        { status: 401 }
      );
    }

    const { token, expiresAt } = await createMerchantSession(account.id);
    const stores = await getMerchantAccountStores(account.id);

    const response = NextResponse.json({
      success: true,
      token,
      expiresAt: expiresAt.toISOString(),
      account: {
        id: account.id,
        email: account.email,
        name: account.name,
        phone: account.phone,
        hasOwnerPin: Boolean(account.ownerPinHash),
        createdAt: account.createdAt,
      },
      stores,
    });

    response.cookies.set(MERCHANT_SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      expires: expiresAt,
      secure: process.env.NODE_ENV === 'production',
    });

    return response;
  } catch (error: unknown) {
    console.error('Merchant login error:', error);
    return NextResponse.json({ error: 'Failed to sign in.' }, { status: 500 });
  }
}
