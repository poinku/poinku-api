import crypto from 'crypto';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

async function main() {
  const email = 'demo@wartegstory.com';
  const password = process.env.WARTEG_DEMO_PASSWORD || 'wartegstory2027';
  const slug = 'warteg-story-summarecon';

  const now = new Date();
  const nextYear = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000);
  const trialExpiresAt = new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000);
  const waResetAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

  // 1. Upsert MerchantAccount
  let account = await prisma.merchantAccount.findUnique({ where: { email } });
  if (!account) {
    account = await prisma.merchantAccount.create({
      data: {
        email,
        name: 'Warteg Story Demo',
        passwordHash: hashPassword(password),
      },
    });
    console.log(`Created MerchantAccount: ${account.email}`);
  } else {
    console.log(`Using existing MerchantAccount: ${account.email}`);
  }

  // 2. Upsert Merchant store (configured as a 60-day Founding Partner Pilot on GROWTH)
  let merchant = await prisma.merchant.findUnique({ where: { slug } });
  if (!merchant) {
    merchant = await prisma.merchant.create({
      data: {
        name: 'Warteg Story — Summarecon Bogor',
        slug,
        description:
          'Warteg modern higienis & nyaman di Summarecon Bogor. Aneka lauk rumahan, paket nasi hemat, dan sambal segar setiap hari. IG: @warteg_story',
        bannerUrl: '/demo/store-banner-warteg-story.jpg',
        primaryColor: '#B45309',
        email,
        address: 'Kiospace Graha Boulevard Blok H11, Sukatani, Kab. Bogor, Jawa Barat',
        qrExpiryMinutes: 15,
        plan: 'GROWTH',
        subscriptionStatus: 'TRIALING',
        planStartedAt: now,
        planExpiresAt: trialExpiresAt,
        billingNotes: 'Founding Partner Pilot — 60 days free Growth + 500 bonus WA credits',
        waMonthlyAllowance: 300,
        waAllowanceRemaining: 300,
        waAllowanceResetAt: waResetAt,
        waBonusCredits: 500,
      },
    });

    await prisma.subscriptionEvent.create({
      data: {
        merchantId: merchant.id,
        fromPlan: null,
        toPlan: 'GROWTH',
        status: 'TRIALING',
        amountIdr: 0,
        billingPeriod: 'TRIAL',
        reference: 'PILOT-WARTEG-STORY-60D',
        actor: 'SEED_DEMO',
      },
    });

    await prisma.waCreditTransaction.createMany({
      data: [
        {
          merchantId: merchant.id,
          type: 'PLAN_GRANT',
          amount: 300,
          balanceAfter: 300,
          reference: 'Growth pilot monthly allowance',
        },
        {
          merchantId: merchant.id,
          type: 'ADMIN_ADJUSTMENT',
          amount: 500,
          balanceAfter: 800,
          reference: 'Founding Partner Pilot bonus WA credits',
        },
      ],
    });

    console.log(`Created Merchant: ${merchant.name} (${merchant.slug})`);
  } else {
    console.log(`Using existing Merchant: ${merchant.name} (${merchant.slug})`);
  }

  // 3. Ensure OWNER membership
  await prisma.merchantMember.upsert({
    where: {
      accountId_merchantId: {
        accountId: account.id,
        merchantId: merchant.id,
      },
    },
    update: { role: 'OWNER' },
    create: {
      accountId: account.id,
      merchantId: merchant.id,
      role: 'OWNER',
    },
  });

  // 4. Promotion 1: STAMP currency (daily visit stamp card)
  const existingPromos = await prisma.promotion.findMany({
    where: { merchantId: merchant.id },
  });

  let stampPromo = existingPromos.find((p) => p.currency === 'STAMP');
  if (!stampPromo) {
    stampPromo = await prisma.promotion.create({
      data: {
        merchantId: merchant.id,
        title: 'Stempel Makan Hemat Warteg Story',
        description:
          'Dapatkan 1 Poinku Stamp setiap pembelian Paket Nasi di Warteg Story. Tukar dengan Es Teh Manis Jumbo atau Paket Meriah gratis!',
        bannerUrl: '/demo/promo-warteg-story.jpg',
        currency: 'STAMP',
        startAt: now,
        endAt: nextYear,
        voucherValidityType: 'DAYS_AFTER_AWARD',
        voucherValidityDays: 30,
        isActive: true,
      },
    });

    const stampPs = await prisma.pointSystem.create({
      data: {
        merchantId: merchant.id,
        promotionId: stampPromo.id,
        name: 'Poinku Stamp',
        description:
          '1 Poinku Stamp per transaksi Paket Nasi. Berlaku 90 hari sejak didapat.',
        icon: 'heart',
        ruleType: 'FIXED',
        pointsPerUnit: 1,
        amountPerPoint: 10000,
        minSpendAmount: 0,
        maxPointsPerTx: 10,
        pointValidityDays: 90,
        startAt: now,
        endAt: nextYear,
        isActive: true,
      },
    });

    await prisma.reward.createMany({
      data: [
        {
          merchantId: merchant.id,
          promotionId: stampPromo.id,
          pointSystemId: stampPs.id,
          title: 'Gratis Es Teh Manis Jumbo',
          description:
            'Tukarkan 3 Poinku Stamp untuk 1 gelas Es Teh Manis Jumbo dingin & segar.',
          imageUrl: '/demo/reward-es-teh-manis.jpg',
          pointsCost: 3,
          voucherValidityDays: 30,
          startAt: now,
          endAt: nextYear,
          isActive: true,
        },
        {
          merchantId: merchant.id,
          promotionId: stampPromo.id,
          pointSystemId: stampPs.id,
          title: 'Gratis Paket Meriah',
          description:
            'Tukarkan 7 Poinku Stamp untuk 1 Paket Meriah (Nasi + Sayur + Lauk Telur/Tongkol).',
          imageUrl: '/demo/reward-paket-meriah.jpg',
          pointsCost: 7,
          voucherValidityDays: 30,
          startAt: now,
          endAt: nextYear,
          isActive: true,
        },
      ],
    });
    console.log('Created STAMP promotion + PointSystem + 2 vouchers');
  }

  // 5. Promotion 2: POIN currency (spend-based points)
  let poinPromo = existingPromos.find((p) => p.currency === 'POIN');
  if (!poinPromo) {
    poinPromo = await prisma.promotion.create({
      data: {
        merchantId: merchant.id,
        title: 'Poin Makan Siang & Rame-Rame',
        description:
          'Setiap transaksi Rp10.000 = 1 Poinku Poin. Poin tidak pernah kedaluwarsa dan bisa ditukar lauk ayam atau Paket Reguler gratis!',
        bannerUrl: '/demo/promo-warteg-story.jpg',
        currency: 'POIN',
        startAt: now,
        endAt: nextYear,
        voucherValidityType: 'DAYS_AFTER_AWARD',
        voucherValidityDays: 30,
        isActive: true,
      },
    });

    const poinPs = await prisma.pointSystem.create({
      data: {
        merchantId: merchant.id,
        promotionId: poinPromo.id,
        name: 'Poinku Poin',
        description:
          'Setiap kelipatan Rp10.000 = 1 Poinku Poin. Poin tidak pernah kedaluwarsa.',
        icon: 'star',
        ruleType: 'AMOUNT_RATIO',
        pointsPerUnit: 1,
        amountPerPoint: 10000,
        minSpendAmount: 10000,
        maxPointsPerTx: 50,
        pointValidityDays: 0,
        startAt: now,
        endAt: nextYear,
        isActive: true,
      },
    });

    await prisma.reward.createMany({
      data: [
        {
          merchantId: merchant.id,
          promotionId: poinPromo.id,
          pointSystemId: poinPs.id,
          title: 'Gratis Lauk Ayam Balado / Serundeng',
          description:
            'Tukarkan 15 Poinku Poin untuk 1 porsi lauk Ayam Balado atau Ayam Goreng Serundeng.',
          imageUrl: '/demo/reward-lauk-ayam.jpg',
          pointsCost: 15,
          voucherValidityDays: 30,
          startAt: now,
          endAt: nextYear,
          isActive: true,
        },
        {
          merchantId: merchant.id,
          promotionId: poinPromo.id,
          pointSystemId: poinPs.id,
          title: 'Gratis Paket Reguler',
          description:
            'Tukarkan 25 Poinku Poin untuk 1 Paket Reguler (Nasi + Sayur + Lauk Ayam/Ikan).',
          imageUrl: '/demo/reward-paket-reguler.jpg',
          pointsCost: 25,
          voucherValidityDays: 30,
          startAt: now,
          endAt: nextYear,
          isActive: true,
        },
      ],
    });
    console.log('Created POIN promotion + PointSystem + 2 vouchers');
  }

  console.log('\n✅ Warteg Story demo account ready!');
  console.log(`- Merchant Portal Login: ${email}`);
  console.log(`- Password: ${password}`);
  console.log(`- Store Slug: /store/${slug}`);
}

main()
  .catch((e) => {
    console.error('❌ Seed error:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
