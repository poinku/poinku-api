import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  getMerchantAccountStores,
  getMerchantSession,
  requireOwnerPrivilege,
} from '@/lib/merchant-auth';

export async function POST(req: NextRequest) {
  try {
    const session = await getMerchantSession(req);
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const promotionId =
      typeof body?.promotionId === 'string' ? body.promotionId.trim() : '';
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    const description =
      typeof body?.description === 'string' && body.description.trim().length > 0
        ? body.description.trim()
        : null;
    const pointsCost = Math.max(1, Number(body?.pointsCost) || 1);
    const voucherValidityDays = Math.max(
      0,
      Number(body?.voucherValidityDays ?? 30)
    );

    if (!promotionId) {
      return NextResponse.json(
        { error: 'Every voucher must belong to a specific promotion (promotionId is required).' },
        { status: 400 }
      );
    }
    if (!title) {
      return NextResponse.json(
        { error: 'Voucher title is required.' },
        { status: 400 }
      );
    }

    const promotion = await prisma.promotion.findUnique({
      where: { id: promotionId },
      include: {
        pointSystems: {
          orderBy: { createdAt: 'asc' },
          take: 1,
        },
      },
    });

    if (!promotion) {
      return NextResponse.json({ error: 'Promotion not found.' }, { status: 404 });
    }

    const guard = await requireOwnerPrivilege(req, session, promotion.merchantId);
    if (!guard.ok) {
      return NextResponse.json({ error: guard.error }, { status: guard.status });
    }

    // Match the promotion's immutable currency point system
    let pointSystemId: string | null = promotion.pointSystems[0]?.id ?? null;
    if (!pointSystemId) {
      const ruleType = promotion.currency === 'POIN' ? 'AMOUNT_RATIO' : 'FIXED';
      const fallbackPs = await prisma.pointSystem.findFirst({
        where: { merchantId: promotion.merchantId, ruleType, isActive: true },
      });
      pointSystemId = fallbackPs?.id ?? null;
    }

    const reward = await prisma.reward.create({
      data: {
        merchantId: promotion.merchantId,
        promotionId: promotion.id,
        pointSystemId,
        title,
        description,
        pointsCost,
        voucherValidityDays,
        startAt: promotion.startAt,
        endAt: promotion.endAt,
        isActive: true,
      },
    });

    const stores = await getMerchantAccountStores(session.account.id);
    return NextResponse.json({ success: true, reward, stores }, { status: 201 });
  } catch (error: unknown) {
    console.error('Create voucher error:', error);
    return NextResponse.json(
      { error: 'Failed to create voucher.' },
      { status: 500 }
    );
  }
}
