import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  CUSTOMER_SESSION_COOKIE,
  createCustomerSession,
  getCustomerAccountOverview,
  normalizeEmail,
} from '@/lib/customer-auth';

interface GoogleTokenInfo {
  sub?: string;
  email?: string;
  email_verified?: string | boolean;
  name?: string;
  picture?: string;
  aud?: string;
  iss?: string;
  error_description?: string;
}

const VALID_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const idToken = typeof body?.idToken === 'string' ? body.idToken.trim() : '';

    if (!idToken) {
      return NextResponse.json(
        { error: 'Google idToken is required.' },
        { status: 400 }
      );
    }

    const verifyRes = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`
    );
    const info = (await verifyRes.json()) as GoogleTokenInfo;

    if (!verifyRes.ok || !info.sub || !info.email) {
      return NextResponse.json(
        { error: info.error_description || 'Invalid Google ID token.' },
        { status: 401 }
      );
    }

    if (info.iss && !VALID_ISSUERS.has(info.iss)) {
      return NextResponse.json(
        { error: 'Invalid Google token issuer.' },
        { status: 401 }
      );
    }

    const isVerified = info.email_verified === true || info.email_verified === 'true';
    if (!isVerified) {
      return NextResponse.json(
        { error: 'Google account email is not verified.' },
        { status: 401 }
      );
    }

    const expectedClientId = process.env.GOOGLE_CLIENT_ID?.trim();
    if (expectedClientId && info.aud !== expectedClientId) {
      return NextResponse.json(
        { error: 'Google token audience does not match configured client ID.' },
        { status: 401 }
      );
    }

    const email = normalizeEmail(info.email);
    const googleId = info.sub;
    const displayName = info.name?.trim() || email.split('@')[0];
    const avatarUrl = info.picture?.trim() || null;
    const now = new Date();

    let account = await prisma.customerAccount.findFirst({
      where: { OR: [{ googleId }, { email }] },
    });

    let isNewAccount = false;

    if (!account) {
      isNewAccount = true;
      account = await prisma.customerAccount.create({
        data: {
          email,
          emailVerifiedAt: now,
          googleId,
          name: displayName,
          avatarUrl,
        },
      });
    } else if (
      !account.googleId ||
      !account.emailVerifiedAt ||
      (avatarUrl && !account.avatarUrl) ||
      !account.name
    ) {
      account = await prisma.customerAccount.update({
        where: { id: account.id },
        data: {
          googleId: account.googleId ?? googleId,
          emailVerifiedAt: account.emailVerifiedAt ?? now,
          avatarUrl: account.avatarUrl ?? avatarUrl,
          name: account.name ?? displayName,
        },
      });
    }

    const { token, expiresAt } = await createCustomerSession(account.id);
    const overview = await getCustomerAccountOverview(account.id);

    const response = NextResponse.json({
      success: true,
      isNewAccount,
      token,
      expiresAt: expiresAt.toISOString(),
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
    console.error('Customer Google OAuth error:', error);
    return NextResponse.json(
      { error: 'Failed to authenticate with Google.' },
      { status: 500 }
    );
  }
}
