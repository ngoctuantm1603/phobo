import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { BrandRepository, ContentItemRepository } from '@phobo/database';
import { AiError, FakeAiAdapter, GrokAiAdapter, type AiAdapter, type CaptionInput } from '@phobo/ai-adapter';
import { AppError, ErrorCodes, type TenantContext } from '@phobo/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuditService } from '../audit/audit.service.js';
import { getConfig } from '../config.js';
import { WriteRateLimiter } from '../common/write-rate-limit.js';

export type CaptionDraftRequest = Pick<CaptionInput, 'brief' | 'tone' | 'length' | 'count'> & {
  brandId: string;
  useExamples: boolean;
};

@Injectable()
export class CaptionService implements OnModuleDestroy {
  private readonly config = getConfig();
  private readonly limiter = new WriteRateLimiter(this.config.REDIS_URL, undefined, 3_600_000);
  constructor(@Inject(AuditService) private readonly audit: AuditService) {}

  private adapter(req: FastifyRequest): AiAdapter | null {
    if (this.config.AI_PROVIDER === 'fake') return new FakeAiAdapter();
    if (this.config.AI_PROVIDER === 'grok' && this.config.XAI_API_KEY) {
      return new GrokAiAdapter({
        apiKey: this.config.XAI_API_KEY,
        model: this.config.XAI_MODEL,
        baseUrl: this.config.XAI_BASE_URL,
        logger: { info: (fields) => req.log.info(fields, 'caption generated') },
      });
    }
    return null;
  }

  async status(ctx: TenantContext, brandId?: string) {
    const provider = this.config.AI_PROVIDER;
    const enabled = provider === 'fake' || (provider === 'grok' && Boolean(this.config.XAI_API_KEY));
    const brand = brandId ? await new BrandRepository(ctx).findById(brandId) : null;
    if (brandId && !brand) throw new AppError(ErrorCodes.NOT_FOUND, 'Không tìm thấy brand', 404);
    return {
      enabled,
      provider,
      model: enabled ? (provider === 'fake' ? 'fake' : this.config.XAI_MODEL) : null,
      ...(brand ? { examplesAllowed: !this.config.AI_EXAMPLES_DISABLED_BRANDS.includes(brand.slug) } : {}),
    };
  }

  async generate(
    ctx: TenantContext,
    userId: string,
    input: CaptionDraftRequest,
    req: FastifyRequest,
    reply: FastifyReply,
  ) {
    const adapter = this.adapter(req);
    if (!adapter) throw new AppError(ErrorCodes.AI_UNAVAILABLE, 'Tính năng AI chưa được bật.', 503);
    const brand = await new BrandRepository(ctx).findById(input.brandId);
    if (!brand) throw new AppError(ErrorCodes.NOT_FOUND, 'Không tìm thấy brand', 404);
    const limit = await this.limiter.consume('ai:caption:' + userId, 20);
    if (!limit.allowed) {
      reply.header('Retry-After', String(limit.retryAfter));
      throw new AppError(ErrorCodes.RATE_LIMITED, 'Đã đạt giới hạn 20 lần tạo nháp mỗi giờ.', 429);
    }
    const examples =
      input.useExamples && !this.config.AI_EXAMPLES_DISABLED_BRANDS.includes(brand.slug)
        ? await new ContentItemRepository(ctx).recentApprovedCaptions(brand.id)
        : [];
    try {
      const result = await adapter.generateCaptions({
        brandName: brand.name,
        examples,
        brief: input.brief,
        tone: input.tone,
        length: input.length,
        count: input.count,
      });
      await this.audit.record(
        ctx,
        'ai.caption_generated',
        {
          targetId: brand.id,
          payload: {
            brandId: brand.id,
            model: result.model,
            count: result.drafts.length,
            briefLength: input.brief.length,
          },
        },
        req,
      );
      return { drafts: result.drafts, model: result.model, examplesUsed: examples.length };
    } catch (error) {
      if (!(error instanceof AiError)) throw error;
      throw new AppError(
        error.code,
        error.code === 'AI_TIMEOUT'
          ? 'Grok phản hồi quá chậm. Vui lòng thử lại.'
          : 'Grok chưa tạo được bản nháp hợp lệ. Vui lòng thử lại.',
        error.code === 'AI_TIMEOUT' ? 504 : 502,
      );
    }
  }

  onModuleDestroy() {
    this.limiter.close();
  }
}
