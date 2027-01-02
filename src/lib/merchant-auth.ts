import crypto from 'crypto';
import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import prisma from './prisma';

export const MERCHANT_SESSION_COOKIE = 'poinku_merchant_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function extractBearerToken(req?: NextRequest | Request): string | null {
  if (!req) return null;
  const auth = req.headers.get('authorization');
  if (!auth) return null;
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export function slugifyStoreName(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'store';
}

export async function createMerchantSession(accountId: string) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  await prisma.merchantSession.create({
    data: {
      accountId,
      token,
      expiresAt,
    },
  });

  return { token, expiresAt };
}

export async function getMerchantSessionToken(req?: NextRequest | Request): Promise<string | null> {
  const bearer = extractBearerToken(req);
  if (bearer) return bearer;
  const cookieStore = await cookies();
  return cookieStore.get(MERCHANT_SESSION_COOKIE)?.value ?? null;
}

export async function getMerchantSession(req?: NextRequest | Request) {
  const token = await getMerchantSessionToken(req);
  if (!token) return null;

  const session = await prisma.merchantSession.findUnique({
    where: { token },
    include: {
      account: {
        select: {
          id: true,
          email: true,
          name: true,
          phone: true,
          avatarUrl: true,
          ownerPinHash: true,
          createdAt: true,
        },
      },
    },
  });

  if (!session || session.expiresAt <= new Date()) {
    if (session) {
      await prisma.merchantSession.delete({ where: { id: session.id } }).catch(() => {});
    }
    return null;
  }

  return session;
}

export function serializeMerchantAccount(account: {
  id: string;
  email: string;
  name: string;
  phone: string | null;
  avatarUrl?: string | null;
  ownerPinHash?: string | null;
  createdAt: Date;
}) {
  return {
    id: account.id,
    email: account.email,
    name: account.name,
    phone: account.phone,
    avatarUrl: account.avatarUrl ?? null,
    hasOwnerPin: Boolean(account.ownerPinHash),
    createdAt: account.createdAt,
  };
}

/**
 * Checks that the signed-in merchant account has OWNER role on the store (when merchantId provided)
 * AND supplies a valid x-owner-pin header if the account has an Owner PIN configured.
 */
export async function requireOwnerPrivilege(
  req: NextRequest | Request,
  session: NonNullable<Awaited<ReturnType<typeof getMerchantSession>>>,
  merchantId?: string
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (merchantId) {
    const membership = await prisma.merchantMember.findUnique({
      where: {
        accountId_merchantId: {
          accountId: session.account.id,
          merchantId,
        },
      },
    });
    if (!membership) {
      return { ok: false, status: 403, error: 'Forbidden' };
    }
    if (membership.role !== 'OWNER') {
      return {
        ok: false,
        status: 403,
        error: 'Only the store owner can perform this action.',
      };
    }
  }

  if (session.account.ownerPinHash) {
    const providedPin = req.headers.get('x-owner-pin')?.trim() || '';
    if (!providedPin || !verifyPassword(providedPin, session.account.ownerPinHash)) {
      return {
        ok: false,
        status: 403,
        error: 'Owner PIN required. Unlock Owner Mode to perform this action.',
      };
    }
  }

  return { ok: true };
}

export async function getMerchantAccountStores(accountId: string) {
  const memberships = await prisma.merchantMember.findMany({
    where: { accountId },
    include: {
      merchant: {
        include: {
          pointSystems: {
            where: { isActive: true },
            orderBy: { createdAt: 'asc' },
            select: {
              id: true,
              promotionId: true,
              name: true,
              description: true,
              icon: true,
              ruleType: true,
              pointsPerUnit: true,
              amountPerPoint: true,
              minSpendAmount: true,
              maxPointsPerTx: true,
              pointValidityDays: true,
            },
          },
          promotions: {
            orderBy: { createdAt: 'desc' },
            select: {
              id: true,
              title: true,
              description: true,
              bannerUrl: true,
              currency: true,
              startAt: true,
              endAt: true,
              voucherValidityType: true,
              voucherValidityDays: true,
              voucherExpiresAt: true,
              isActive: true,
              rewards: {
                orderBy: { pointsCost: 'asc' },
                select: {
                  id: true,
                  promotionId: true,
                  title: true,
                  description: true,
                  imageUrl: true,
                  pointsCost: true,
                  pointSystemId: true,
                  voucherValidityDays: true,
                  endAt: true,
                  isActive: true,
                },
              },
            },
          },
          rewards: {
            where: { isActive: true },
            orderBy: { pointsCost: 'asc' },
            select: {
              id: true,
              promotionId: true,
              title: true,
              description: true,
              imageUrl: true,
              pointsCost: true,
              pointSystemId: true,
              voucherValidityDays: true,
              endAt: true,
            },
          },
          _count: {
            select: {
              rewards: true,
              wallets: true,
              claimTokens: true,
            },
          },
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  });

  return memberships.map((m) => ({
    role: m.role,
    id: m.merchant.id,
    name: m.merchant.name,
    slug: m.merchant.slug,
    description: m.merchant.description,
    logoUrl: m.merchant.logoUrl,
    bannerUrl: m.merchant.bannerUrl,
    primaryColor: m.merchant.primaryColor,
    address: m.merchant.address,
    phone: m.merchant.phone,
    email: m.merchant.email,
    qrExpiryMinutes: m.merchant.qrExpiryMinutes,
    pointSystems: m.merchant.pointSystems,
    promotions: m.merchant.promotions,
    rewards: m.merchant.rewards,
    counts: m.merchant._count,
  }));
}
