// Авторизация: доступ к боту и Mini App только для OWNER_ID.

import { EndpointError } from 'sdk';
import { OWNER_ID } from './config.js';

export function isOwnerUserId(userId) {
  return Number.isFinite(Number(userId)) && Number(userId) === OWNER_ID;
}

// ctx.initData уже проверен платформой; проверяем, что это владелец.
export function assertOwner(ctx) {
  const userId = ctx?.initData?.user?.id;
  if (!isOwnerUserId(userId)) {
    throw new EndpointError('Доступ разрешён только владельцу.', { code: 'FORBIDDEN' });
  }
  return OWNER_ID;
}
