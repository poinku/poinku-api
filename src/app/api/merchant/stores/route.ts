import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  getMerchantAccountStores,
  getMerchantSession,
  requireOwnerPrivilege,
  slugifyStoreName,
} from '@/lib/merchant-auth';
import { getHighestPlanForAccount, planLimitErrorResponse } from '@/lib/plans';

export async function GET(req: NextRequest) {
  const session = await getMerchantSession(req);
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const stores = await getMerchantAccountStores(session.account.id);
  return NextResponse.json({ success: true, stores });
}

export async function POST(req: NextRequest) {
  try {
    const session = await getMerchantSession(req);
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const guard = await requireOwnerPrivilege(req, session);
    if (!guard.ok) {
      return NextResponse.json({ error: guard.error }, { status: guard.status });
    }

    const accountPlan = await getHighestPlanForAccount(session.account.id);
    if (
      accountPlan.currentOutlets >= 1 &&
      accountPlan.maxOutlets !== null &&
      accountPlan.currentOutlets >= accountPlan.maxOutlets
    ) {
      return planLimitErrorResponse({
        code: 'OUTLET_LIMIT_REACHED',
        message: `Outlet limit reached (${accountPlan.currentOutlets}/${accountPlan.maxOutlets}). Upgrade your plan to add more outlets.`,
        upgradeTo: accountPlan.effectivePlan === 'STARTER' ? 'GROWTH' : 'BUSINESS',
        current: accountPlan.currentOutlets,
        limit: accountPlan.maxOutlets,
      });
    }

    const body = await req.json();
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    const description = typeof body?.description === 'string' ? body.description.trim() : null;
    const address = typeof body?.address === 'string' ? body.address.trim() : null;
    const phone = typeof body?.phone === 'string' ? body.phone.trim() : null;
    const primaryColor =
      typeof body?.primaryColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(body.primaryColor)
        ? body.primaryColor
        : '#4F46E5';

    if (!name) {
      return NextResponse.json({ error: 'Store name is required.' }, { status: 400 });
    }

    const baseSlug = slugifyStoreName(name);
    let slug = baseSlug;
    let suffix = 1;
    while (await prisma.merchant.findUnique({ where: { slug } })) {
      slug = `${baseSlug}-${suffix++}`;
    }

    const merchant = await prisma.$transaction(async (tx) => {
      const created = await tx.merchant.create({
        data: {
          name,
          slug,
          description: description || null,
          address: address || null,
          phone: phone || session.account.phone || null,
          email: session.account.email,
          primaryColor,
        },
      });

      await tx.merchantMember.create({
        data: {
          accountId: session.account.id,
          merchantId: created.id,
          role: 'OWNER',
        },
      });

      await tx.pointSystem.create({
        data: {
          merchantId: created.id,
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

      return created;
    });

    const stores = await getMerchantAccountStores(session.account.id);
    return NextResponse.json({ success: true, store: merchant, stores }, { status: 201 });
  } catch (error: unknown) {
    console.error('Create store error:', error);
    return NextResponse.json({ error: 'Failed to create store.' }, { status: 500 });
  }
}
