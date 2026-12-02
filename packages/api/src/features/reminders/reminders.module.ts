import { Module } from '@nestjs/common';
import { AuthenticationServiceModule } from '../authentication/authentication.service.module';
import { DocumentStoreModule } from '../document/document.store.module';
import { DocumentAuditServiceModule } from '../document/document-audit.service.module';
import { RemindersController } from './reminders.controller';
import { RemindersStoreModule } from './reminders.store.module';
import { RemindersService } from './reminders.service';

@Module({
  imports: [
    AuthenticationServiceModule,
    DocumentStoreModule,
    DocumentAuditServiceModule,
    RemindersStoreModule,
  ],
  controllers: [RemindersController],
  providers: [RemindersService],
})
export class RemindersModule {}
