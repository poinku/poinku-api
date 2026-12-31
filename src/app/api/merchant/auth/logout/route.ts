import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  MERCHANT_SESSION_COOKIE,
  getMerchantSessionToken,
} from '@/lib/merchant-auth';

export async function POST(req: NextRequest) {
  try {
    const token = await getMerchantSessionToken(req);
    if (token) {
      await prisma.merchantSession.deleteMany({ where: { token } }).catch(() => {});
    }

    const response = NextResponse.json({ success: true });
    response.cookies.set(MERCHANT_SESSION_COOKIE, '', {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
      secure: process.env.NODE_ENV === 'production',
    });
    return response;
  } catch (error: unknown) {
    console.error('Merchant logout error:', error);
    return NextResponse.json({ error: 'Failed to sign out.' }, { status: 500 });
  }
}
