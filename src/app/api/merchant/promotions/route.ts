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

    const result = await prisma.$transaction(async (tx) => {
      const promotion = await tx.promotion.create({
        data: {
          merchantId,
          title,
          description,
          startAt,
          endAt,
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
