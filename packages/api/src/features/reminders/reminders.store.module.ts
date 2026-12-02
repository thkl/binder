import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { DocumentReminderStore } from './store/document-reminder.store';

@Module({
  imports: [DatabaseModule],
  providers: [DocumentReminderStore],
  exports: [DocumentReminderStore],
})
export class RemindersStoreModule {}
