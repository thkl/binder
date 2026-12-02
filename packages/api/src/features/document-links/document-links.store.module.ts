import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { DocumentLinkStore } from './store/document-link.store';

@Module({
  imports: [DatabaseModule],
  providers: [DocumentLinkStore],
  exports: [DocumentLinkStore],
})
export class DocumentLinksStoreModule {}
