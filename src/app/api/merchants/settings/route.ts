import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { sendWhatsAppMessage } from '@/lib/fonnte';
import { generatePosApiKey } from '@/lib/pos-auth';
import { getMerchantSession, requireOwnerPrivilege } from '@/lib/merchant-auth';
import { getEffectiveLimits, planLimitErrorResponse } from '@/lib/plans';

export async function POST(req: NextRequest) {
  try {
    const session = await getMerchantSession(req);
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const { merchantId, fonnteToken, testPhone, qrExpiryMinutes, regenerateApiKey } = body;

    if (!merchantId) {
      return NextResponse.json({ error: 'merchantId wajib diisi' }, { status: 400 });
    }

    const guard = await requireOwnerPrivilege(req, session, merchantId);
    if (!guard.ok) {
      return NextResponse.json({ error: guard.error }, { status: guard.status });
    }

    const existing = await prisma.merchant.findUnique({
      where: { id: merchantId },
      select: {
        id: true,
        plan: true,
        subscriptionStatus: true,
        planExpiresAt: true,
        overrideMonthlyClaims: true,
        overrideMaxPromotions: true,
        overrideMaxRewards: true,
      },
    });
    if (!existing) {
      return NextResponse.json({ error: 'Merchant tidak ditemukan' }, { status: 404 });
    }

    const limits = getEffectiveLimits(existing);

    const dataToUpdate: {
      fonnteToken?: string | null;
      qrExpiryMinutes?: number;
      apiKey?: string;
    } = {};
    if (fonnteToken !== undefined) {
      dataToUpdate.fonnteToken = fonnteToken?.trim() || null;
    }
    if (qrExpiryMinutes !== undefined) {
      const requestedMinutes = Math.max(1, Number(qrExpiryMinutes) || 15);
      if (requestedMinutes !== 15 && !limits.allowCustomQrExpiry) {
        return planLimitErrorResponse({
          code: 'QR_EXPIRY_PLAN_REQUIRED',
          message: 'Pengaturan masa berlaku QR kustom memerlukan paket Growth atau lebih tinggi.',
          upgradeTo: 'GROWTH',
        });
      }
      dataToUpdate.qrExpiryMinutes = requestedMinutes;
    }
    if (regenerateApiKey) {
      if (!limits.allowPosApi) {
        return planLimitErrorResponse({
          code: 'POS_API_PLAN_REQUIRED',
          message: 'POS API Key hanya tersedia pada paket Business.',
          upgradeTo: 'BUSINESS',
        });
      }
      dataToUpdate.apiKey = generatePosApiKey();
    }

    const updated = await prisma.merchant.update({
      where: { id: merchantId },
      data: dataToUpdate,
    });

    let testResult = null;
    if (testPhone) {
      testResult = await sendWhatsAppMessage({
        phone: testPhone,
        message: `Halo! Ini adalah pesan uji coba integrasi WhatsApp Fonnte untuk *${updated.name}* melalui platform *Poinku* 🚀`,
        merchantId: updated.id,
        customToken: updated.fonnteToken,
      });
    }

    return NextResponse.json({
      success: true,
      merchant: updated,
      testResult,
    });
  } catch (error: unknown) {
    console.error('Error updating merchant settings:', error);
    return NextResponse.json({ error: 'Gagal memperbarui pengaturan' }, { status: 500 });
  }
}
