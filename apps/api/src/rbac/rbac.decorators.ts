import { SetMetadata } from '@nestjs/common';
import type { Action } from '@phobo/permissions';
import { AUTHENTICATED_ROUTE, CAN_ROUTE } from './rbac.constants.js';

export type PageParam = 'id' | 'pageId' | 'body.facebook_page_id';

export interface CanMetadata {
  action: Action;
  pageParam?: PageParam;
  collection?: boolean;
}

export const Can = (action: Action, options: { pageParam?: PageParam; collection?: boolean } = {}) =>
  SetMetadata(CAN_ROUTE, { action, ...options } satisfies CanMetadata);

/**
 * Explicit exemption for authenticated self-service routes that have no Action
 * in the frozen RBAC matrix (RBAC-01 CHALLENGE).
 */
export const Authenticated = () => SetMetadata(AUTHENTICATED_ROUTE, true);
