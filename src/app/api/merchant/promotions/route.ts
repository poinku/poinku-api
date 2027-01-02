import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  getMerchantAccountStores,
  getMerchantSession,
  requireOwnerPrivilege,
} from '@/lib/merchant-auth';
import {
  countActivePromotions,
  getEffectiveLimits,
  planLimitErrorResponse,
} from '@/lib/plans';

export async function POST(req: NextRequest) {
  try {
    const session = await getMerchantSession(req);
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const merchantId = typeof body?.merchantId === 'string' ? body.merchantId.trim() : '';
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    const description =
      typeof body?.description === 'string' && body.description.trim().length > 0
        ? body.description.trim()
        : null;
    const promotionType: 'STAMP' | 'POIN' =
      body?.promotionType === 'POIN' ? 'POIN' : 'STAMP';

    if (!merchantId || !title) {
      return NextResponse.json(
        { error: 'merchantId and promotion title are required.' },
        { status: 400 }
      );
    }

    const guard = await requireOwnerPrivilege(req, session, merchantId);
    if (!guard.ok) {
      return NextResponse.json({ error: guard.error }, { status: guard.status });
    }

    const merchant = await prisma.merchant.findUnique({
      where: { id: merchantId },
      select: {
        plan: true,
        subscriptionStatus: true,
        planExpiresAt: true,
        overrideMonthlyClaims: true,
        overrideMaxPromotions: true,
        overrideMaxRewards: true,
      },
    });
    if (!merchant) {
      return NextResponse.json({ error: 'Store not found.' }, { status: 404 });
    }

    const limits = getEffectiveLimits(merchant);
    if (promotionType === 'POIN' && !limits.allowAmountRatioPoin) {
      return planLimitErrorResponse({
        code: 'POIN_PLAN_REQUIRED',
        message: 'Poinku Poin (spend-based AMOUNT_RATIO rules) requires the Growth plan or higher.',
        upgradeTo: 'GROWTH',
      });
    }

    if (limits.maxActivePromotions !== null) {
      const activePromos = await countActivePromotions(merchantId);
      if (activePromos >= limits.maxActivePromotions) {
        return planLimitErrorResponse({
          code: 'PLAN_LIMIT_REACHED',
          message: `Active promotion limit reached (${activePromos}/${limits.maxActivePromotions}) for the ${limits.label} plan.`,
          upgradeTo: limits.effectivePlan === 'STARTER' ? 'GROWTH' : 'BUSINESS',
          current: activePromos,
          limit: limits.maxActivePromotions,
        });
      }
    }

    const now = new Date();
    const startAt = body?.startAt ? new Date(body.startAt) : now;
    const endAt = body?.endAt
      ? new Date(body.endAt)
      : new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000);

    if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime()) || endAt <= startAt) {
      return NextResponse.json(
        { error: 'Please provide a valid promotion start and end date.' },
        { status: 400 }
      );
    }

    const validValidityTypes = ['PROMOTION_PERIOD', 'DAYS_AFTER_AWARD', 'FIXED_DATE'] as const;
    const voucherValidityType: (typeof validValidityTypes)[number] =
      validValidityTypes.includes(body?.voucherValidityType)
        ? body.voucherValidityType
        : 'DAYS_AFTER_AWARD';

    const voucherTitle =
      typeof body?.voucherTitle === 'string' ? body.voucherTitle.trim() : '';
    const voucherCost = Math.max(
      1,
      Number(body?.voucherCost) || (promotionType === 'STAMP' ? 5 : 25)
    );
    const voucherValidityDays = Math.max(
      0,
      Number(body?.voucherValidityDays ?? 30)
    );

    let voucherExpiresAt: Date | null = null;
    if (voucherValidityType === 'FIXED_DATE') {
      if (!body?.voucherExpiresAt) {
        return NextResponse.json(
          { error: 'Please select a fixed expiry date for vouchers.' },
          { status: 400 }
        );
      }
      voucherExpiresAt = new Date(body.voucherExpiresAt);
      if (Number.isNaN(voucherExpiresAt.getTime())) {
        return NextResponse.json(
          { error: 'Invalid voucher expiry date.' },
          { status: 400 }
        );
      }
    }

    const result = await prisma.$transaction(async (tx) => {
      const promotion = await tx.promotion.create({
        data: {
          merchantId,
          title,
          description,
          currency: promotionType,
          startAt,
          endAt,
          voucherValidityType,
          voucherValidityDays,
          voucherExpiresAt,
          isActive: true,
        },
      });

      let pointSystem;
      if (promotionType === 'STAMP') {
        pointSystem = await tx.pointSystem.create({
          data: {
            merchantId,
            promotionId: promotion.id,
            name: 'Poinku Stamp',
            description: description || `Poinku Stamp for ${title}.`,
            icon: 'star',
            ruleType: 'FIXED',
            pointsPerUnit: 1,
            pointValidityDays: 90,
            startAt,
            endAt,
            isActive: true,
          },
        });
      } else {
        const existingPoin = await tx.pointSystem.findFirst({
          where: { merchantId, ruleType: 'AMOUNT_RATIO', isActive: true },
        });
        pointSystem =
          existingPoin ||
          (await tx.pointSystem.create({
            data: {
              merchantId,
              promotionId: promotion.id,
              name: 'Poinku Poin',
              description: 'Poinku Poin never expires and can be traded for vouchers.',
              icon: 'star',
              ruleType: 'AMOUNT_RATIO',
              pointsPerUnit: 1,
              amountPerPoint: 10000,
              maxPointsPerTx: 50,
              pointValidityDays: 0,
              startAt,
              endAt,
              isActive: true,
            },
          }));
      }

      let reward = null;
      if (voucherTitle) {
        reward = await tx.reward.create({
          data: {
            merchantId,
            promotionId: promotion.id,
            pointSystemId: pointSystem.id,
            title: voucherTitle,
            description:
              promotionType === 'STAMP'
                ? `Redeemable with ${voucherCost} Poinku Stamp from "${title}".`
                : `Redeemable with ${voucherCost} Poinku Poin.`,
            pointsCost: voucherCost,
            voucherValidityDays,
            startAt,
            endAt,
            isActive: true,
          },
        });
      }

      return { promotion, pointSystem, reward };
    });

    const stores = await getMerchantAccountStores(session.account.id);
    return NextResponse.json(
      { success: true, ...result, stores },
      { status: 201 }
    );
  } catch (error: unknown) {
    console.error('Create promotion error:', error);
    return NextResponse.json(
      { error: 'Failed to create promotion.' },
      { status: 500 }
    );
  }
}
