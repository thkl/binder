import { Module } from '@nestjs/common';
import { AuthenticationServiceModule } from '../authentication/authentication.service.module';
import { DocumentStoreModule } from '../document/document.store.module';
import { DocumentAuditServiceModule } from '../document/document-audit.service.module';
import { DocumentLinksController } from './document-links.controller';
import { DocumentLinksStoreModule } from './document-links.store.module';
import { DocumentLinksService } from './document-links.service';

@Module({
  imports: [
    AuthenticationServiceModule,
    DocumentStoreModule,
    DocumentAuditServiceModule,
    DocumentLinksStoreModule,
  ],
  controllers: [DocumentLinksController],
  providers: [DocumentLinksService],
})
export class DocumentLinksModule {}
