import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  getMerchantSession,
  hashPassword,
  verifyPassword,
} from '@/lib/merchant-auth';

export async function POST(req: NextRequest) {
  try {
    const session = await getMerchantSession(req);
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const pin = typeof body?.pin === 'string' ? body.pin.trim() : '';
    const currentPin =
      typeof body?.currentPin === 'string' ? body.currentPin.trim() : '';

    if (!/^\d{4,8}$/.test(pin)) {
      return NextResponse.json(
        { error: 'Owner PIN must be 4 to 8 digits.' },
        { status: 400 }
      );
    }

    if (session.account.ownerPinHash) {
      if (!currentPin || !verifyPassword(currentPin, session.account.ownerPinHash)) {
        return NextResponse.json(
          { error: 'Current Owner PIN is incorrect.' },
          { status: 403 }
        );
      }
    }

    await prisma.merchantAccount.update({
      where: { id: session.account.id },
      data: { ownerPinHash: hashPassword(pin) },
    });

    return NextResponse.json({ success: true, hasOwnerPin: true });
  } catch (error: unknown) {
    console.error('Set owner PIN error:', error);
    return NextResponse.json(
      { error: 'Failed to save Owner PIN.' },
      { status: 500 }
    );
  }
}
