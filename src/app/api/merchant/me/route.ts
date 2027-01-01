import { NextRequest, NextResponse } from 'next/server';
import {
  getMerchantAccountStores,
  getMerchantSession,
  serializeMerchantAccount,
} from '@/lib/merchant-auth';

export async function GET(req: NextRequest) {
  try {
    const session = await getMerchantSession(req);
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const stores = await getMerchantAccountStores(session.account.id);
    return NextResponse.json({
      success: true,
      account: serializeMerchantAccount(session.account),
      stores,
    });
  } catch (error: unknown) {
    console.error('Merchant me error:', error);
    return NextResponse.json({ error: 'Failed to load profile.' }, { status: 500 });
  }
}
