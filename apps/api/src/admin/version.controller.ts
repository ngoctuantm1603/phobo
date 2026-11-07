import { Controller, Get } from '@nestjs/common';
import { Public } from '../auth/auth.decorators.js';
import { APP_VERSION } from '../config.js';

@Controller()
export class VersionController {
  @Public()
  @Get('version')
  getVersion() {
    return { version: APP_VERSION };
  }
}
