import { Injectable } from '@nestjs/common';
import { Op } from 'sequelize';
import { BaseCrudStore } from '../../../shared/datastore/base-crud.store';
import { DocumentReminder } from '../models/document-reminder.entity';

@Injectable()
export class DocumentReminderStore extends BaseCrudStore<DocumentReminder> {
  constructor() {
    super(DocumentReminder);
    this.registerIdField('uuid');
  }

  listActive(ownerUuid: string): Promise<DocumentReminder[]> {
    return this.model.findAll({
      where: { ownerUuid, completedAt: null },
      order: [
        ['reminderDate', 'ASC'],
        ['createdAt', 'ASC'],
      ],
      limit: 100,
    });
  }

  listForDocument(ownerUuid: string, documentUuid: string): Promise<DocumentReminder[]> {
    return this.model.findAll({
      where: { ownerUuid, documentUuid },
      order: [
        ['reminderDate', 'ASC'],
        ['createdAt', 'ASC'],
      ],
      limit: 50,
    });
  }

  findOwned(uuid: string, ownerUuid: string): Promise<DocumentReminder | null> {
    return this.model.findOne({ where: { uuid, ownerUuid } });
  }

  async updateCompleted(uuid: string, ownerUuid: string, completed: boolean): Promise<number> {
    const [updated] = await this.model.update(
      { completedAt: completed ? new Date() : null },
      { where: { uuid, ownerUuid } },
    );
    return updated;
  }

  removeOwned(uuid: string, ownerUuid: string): Promise<number> {
    return this.model.destroy({ where: { uuid, ownerUuid } });
  }
}
