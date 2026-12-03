import { Module } from '@nestjs/common';
import type { AppConfig } from '../config/config';
import { APP_CONFIG } from '../config/config.module';
import { ConversionLimiter } from './conversion-limiter';
import { FileStorageService } from './file-storage.service';
import { FilesController } from './files.controller';
import { FilesService } from './files.service';

@Module({
  controllers: [FilesController],
  providers: [
    FilesService,
    FileStorageService,
    // Une seule file pour toute l'API : envois de vocaux et transcriptions partagent les mêmes places.
    { provide: ConversionLimiter, useFactory: (config: AppConfig) => new ConversionLimiter(config.voiceConversion), inject: [APP_CONFIG] },
  ],
  exports: [FilesService, FileStorageService],
})
export class FilesModule {}
