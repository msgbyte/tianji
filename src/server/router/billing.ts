import { Router, raw } from 'express';
import crypto from 'crypto';
import { env } from '../utils/env.js';
import { get } from 'lodash-es';
import {
  addCredit,
  checkIsValidProduct,
  getTierEnumByVariantId,
  listCreditPacks,
  updateWorkspaceSubscription,
} from '../model/billing/index.js';
import { prisma } from '../model/_client.js';
import dayjs from 'dayjs';
import { WorkspaceSubscriptionTier } from '@prisma/client';

export const billingRouter = Router();

billingRouter.post(
  '/lemonsqueezy/webhook',
  raw({
    type: () => true,
  }),
  async (req, res) => {
    if (!env.billing.enable) {
      res.status(404).send('Billing is not enabled');
      return;
    }

    const rawBody =
      req.rawBody !== undefined
        ? String(req.rawBody)
        : Buffer.isBuffer(req.body)
          ? req.body.toString('utf8')
          : '';
    const body = req.body;

    signatureIsValid(rawBody, req.get('X-Signature') ?? '');

    const eventName = get(body, 'meta.event_name');
    const workspaceId = get(body, 'meta.custom_data.workspace_id');
    const userId = get(body, 'meta.custom_data.user_id');

    await prisma.lemonSqueezyWebhookEvent.create({
      data: {
        eventName,
        payload: body,
      },
    });

    if (!workspaceId) {
      res.status(500).send('No workspace id');
      return;
    }

    if (eventName === 'subscription_updated') {
      // update user subscription
      const subscriptionId = String(get(body, 'data.id'));
      const rawStoreId = get(body, 'data.attributes.store_id');
      const storeId = rawStoreId != null ? String(rawStoreId) : '';
      const productId = String(get(body, 'data.attributes.product_id'));
      const rawVariantId = get(body, 'data.attributes.variant_id');
      const variantId = rawVariantId != null ? String(rawVariantId) : '';
      const status = get(body, 'data.attributes.status');
      const cardBrand = get(body, 'data.attributes.card_brand');
      const cardLastFour = get(body, 'data.attributes.card_last_four');
      const renewsAt = dayjs(get(body, 'data.attributes.renews_at')).toDate();

      const configuredStoreId = env.billing.lemonSqueezy.storeId;
      const configuredVariantIds = Object.values(
        env.billing.lemonSqueezy.tierVariantId
      ).filter(Boolean);

      if (
        !configuredStoreId ||
        !storeId ||
        !variantId ||
        !configuredVariantIds.includes(variantId) ||
        !checkIsValidProduct(storeId, variantId)
      ) {
        throw new Error(`Invalid product: ${storeId}, ${variantId}`);
      }

      await prisma.lemonSqueezySubscription.upsert({
        create: {
          subscriptionId,
          workspaceId,
          storeId,
          productId,
          variantId,
          status,
          cardBrand,
          cardLastFour,
          renewsAt,
        },
        update: {
          subscriptionId,
          storeId,
          productId,
          variantId,
          status,
          cardBrand,
          cardLastFour,
          renewsAt,
        },
        where: {
          workspaceId,
        },
      });
      await updateWorkspaceSubscription(
        workspaceId,
        status === 'cancelled'
          ? WorkspaceSubscriptionTier.FREE
          : getTierEnumByVariantId(variantId)
      );
    } else if (eventName === 'order_created') {
      const packId = get(body, 'meta.custom_data.pack_id');
      const packCurrency = get(body, 'meta.custom_data.currency');
      const orderStatus = get(body, 'data.attributes.status');
      const variantId = String(
        get(body, 'data.attributes.first_order_item.variant_id')
      );
      const totalAmount = Number(get(body, 'data.attributes.total'));

      if (!packId) {
        throw new Error('Credit pack id not found.');
      }

      if (orderStatus !== 'paid') {
        res.status(200).send('OK');
        return;
      }

      const packs = await listCreditPacks();
      const matchedPack = packs.find((pack) => pack.variantId === variantId);

      if (!matchedPack) {
        throw new Error(`Unknown credit pack variant: ${variantId}`);
      }

      await addCredit(workspaceId, matchedPack.credit, {
        source: 'lemonsqueezy',
        orderId: String(get(body, 'data.id')),
        packId,
        variantId,
        price: totalAmount / 100,
        currency: matchedPack.currency ?? packCurrency,
        workspaceId,
        userId,
      });
    }

    res.status(200).send('OK');
  }
);

function signatureIsValid(rawBody: string, requestSignature: string) {
  const secret = env.billing.lemonSqueezy.signatureSecret;
  if (!secret || !requestSignature) {
    throw new Error('Invalid signature.');
  }

  const hmac = crypto.createHmac('sha256', secret);
  const digest = Buffer.from(hmac.update(rawBody).digest('hex'), 'utf8');
  const signature = Buffer.from(requestSignature, 'utf8');

  if (
    digest.length !== signature.length ||
    !crypto.timingSafeEqual(new Uint8Array(digest), new Uint8Array(signature))
  ) {
    throw new Error('Invalid signature.');
  }
}
