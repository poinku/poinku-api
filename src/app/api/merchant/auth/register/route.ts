import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { isValidEmail, normalizeEmail } from '@/lib/customer-auth';
import {
  MERCHANT_SESSION_COOKIE,
  createMerchantSession,
  getMerchantAccountStores,
  hashPassword,
  slugifyStoreName,
} from '@/lib/merchant-auth';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const email = normalizeEmail(typeof body?.email === 'string' ? body.email : '');
    const password = typeof body?.password === 'string' ? body.password : '';
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    const phone = typeof body?.phone === 'string' ? body.phone.trim() : null;
    const storeName = typeof body?.storeName === 'string' ? body.storeName.trim() : '';

    if (!email || !isValidEmail(email)) {
      return NextResponse.json({ error: 'Valid email is required.' }, { status: 400 });
    }
    if (password.length < 6) {
      return NextResponse.json(
        { error: 'Password must be at least 6 characters.' },
        { status: 400 }
      );
    }
    if (!name) {
      return NextResponse.json({ error: 'Name is required.' }, { status: 400 });
    }

    const existing = await prisma.merchantAccount.findUnique({ where: { email } });
    if (existing) {
      return NextResponse.json(
        { error: 'An account with this email already exists.' },
        { status: 409 }
      );
    }

    const account = await prisma.$transaction(async (tx) => {
      const created = await tx.merchantAccount.create({
        data: {
          email,
          passwordHash: hashPassword(password),
          name,
          phone: phone || null,
        },
        select: {
          id: true,
          email: true,
          name: true,
          phone: true,
          createdAt: true,
        },
      });

      if (storeName) {
        const baseSlug = slugifyStoreName(storeName);
        let slug = baseSlug;
        let suffix = 1;
        while (await tx.merchant.findUnique({ where: { slug } })) {
          slug = `${baseSlug}-${suffix++}`;
        }

        const merchant = await tx.merchant.create({
          data: {
            name: storeName,
            slug,
            email,
            phone: phone || null,
          },
        });

        await tx.merchantMember.create({
          data: {
            accountId: created.id,
            merchantId: merchant.id,
            role: 'OWNER',
          },
        });

        await tx.pointSystem.create({
          data: {
            merchantId: merchant.id,
            name: 'Poinku Stamp',
            description: 'Collect Poinku Stamps on every visit and unlock rewards.',
            icon: 'star',
            ruleType: 'FIXED',
            pointsPerUnit: 1,
            pointValidityDays: 90,
            startAt: new Date(),
            endAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
          },
        });
      }

      return created;
    });

    const { token, expiresAt } = await createMerchantSession(account.id);
    const stores = await getMerchantAccountStores(account.id);

    const response = NextResponse.json({
      success: true,
      token,
      expiresAt: expiresAt.toISOString(),
      account: {
        ...account,
        hasOwnerPin: false,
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
    console.error('Merchant register error:', error);
    return NextResponse.json({ error: 'Failed to register merchant account.' }, { status: 500 });
  }
}
