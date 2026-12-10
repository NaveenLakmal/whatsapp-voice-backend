import { Module } from '@nestjs/common';
import { CallingGateway } from './calling.gateway';
import { CallingService } from './calling.service';

@Module({
  providers: [CallingService, CallingGateway],
  exports: [CallingService],
})
export class CallingModule {}
