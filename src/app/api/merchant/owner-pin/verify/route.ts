import { NextRequest, NextResponse } from 'next/server';
import { getMerchantSession, verifyPassword } from '@/lib/merchant-auth';

export async function POST(req: NextRequest) {
  try {
    const session = await getMerchantSession(req);
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    if (!session.account.ownerPinHash) {
      return NextResponse.json({ success: true, hasOwnerPin: false });
    }

    const body = await req.json();
    const pin = typeof body?.pin === 'string' ? body.pin.trim() : '';
    if (!pin || !verifyPassword(pin, session.account.ownerPinHash)) {
      return NextResponse.json(
        { error: 'Incorrect Owner PIN.' },
        { status: 403 }
      );
    }

    return NextResponse.json({ success: true, hasOwnerPin: true });
  } catch (error: unknown) {
    console.error('Verify owner PIN error:', error);
    return NextResponse.json(
      { error: 'Failed to verify Owner PIN.' },
      { status: 500 }
    );
  }
}
