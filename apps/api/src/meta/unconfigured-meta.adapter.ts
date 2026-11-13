import { MetaApiError, type MetaAdapter } from '@phobo/meta-adapter';

/** Keep the API bootable without Meta credentials; never make a provider request. */
export class UnconfiguredMetaAdapter implements MetaAdapter {
  private unavailable(): never {
    throw new MetaApiError('NOT_SENT', 'META_NOT_CONFIGURED');
  }

  buildAuthorizeUrl(): string {
    return this.unavailable();
  }
  async exchangeCode(): Promise<never> {
    return this.unavailable();
  }
  async listManagedPages(): Promise<never> {
    return this.unavailable();
  }
  async checkCapabilities(_userToken: string, _pageId: string, _signal?: AbortSignal): Promise<never> {
    return this.unavailable();
  }
  async getPageSnapshot(): Promise<never> {
    return this.unavailable();
  }
  async getPageInsights(): Promise<never> {
    return this.unavailable();
  }
  async publish(): Promise<never> {
    return this.unavailable();
  }
  async getPostPermalink(): Promise<never> {
    return this.unavailable();
  }
  async listPublishedPosts(): Promise<never> {
    return this.unavailable();
  }
  async createComment(): Promise<never> {
    return this.unavailable();
  }
}
