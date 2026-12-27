import { Module } from '@nestjs/common';
import { GenesisService } from './genesis.service';
@Module({ providers: [GenesisService], exports: [GenesisService] })
export class GenesisModule {}
