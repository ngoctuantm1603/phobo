import { Module } from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { LoginRateLimitService } from './rate-limit.service.js';
import { SessionGuard } from './session.guard.js';
import { CsrfGuard } from './csrf.guard.js';
import { MfaEnforcementGuard } from './mfa-enforcement.guard.js';
import { MfaService } from './mfa.service.js';
import { AuditModule } from '../audit/audit.module.js';

@Module({
  imports: [AuditModule],
  controllers: [AuthController],
  providers: [
    Reflector,
    AuthService,
    LoginRateLimitService,
    MfaService,
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_GUARD, useClass: MfaEnforcementGuard },
    { provide: APP_GUARD, useClass: CsrfGuard },
  ],
  exports: [AuthService, LoginRateLimitService, MfaService],
})
export class AuthModule {}
