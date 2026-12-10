import { INestApplicationContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IoAdapter } from '@nestjs/platform-socket.io';
import type { ServerOptions } from 'socket.io';
import { createCorsOptions } from './cors.util';

export class ConfiguredIoAdapter extends IoAdapter {
  constructor(
    app: INestApplicationContext,
    private readonly config: ConfigService,
  ) {
    super(app);
  }

  override createIOServer(port: number, options?: ServerOptions) {
    const origins = this.config.get<string[]>('cors.origins') ?? [
      'http://localhost:3001',
      'http://localhost:3000',
    ];
    const allowVercelPreviews =
      this.config.get<boolean>('cors.allowVercelPreviews') ?? false;

    const mergedOptions: ServerOptions = {
      ...(options ?? ({} as ServerOptions)),
      cors: createCorsOptions(origins, allowVercelPreviews),
    };

    return super.createIOServer(port, mergedOptions);
  }
}
