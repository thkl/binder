import { Injectable, NotFoundException } from '@nestjs/common';
import {
  CreateDocumentReminderInput,
  DocumentReminder as DocumentReminderResponse,
  DocumentReminderListResponseSchema,
  DocumentReminderSchema,
} from '@binder/common';
import { DocumentStore } from '../document/store/document.store';
import { Document as DocumentEntity } from '../document/models/document.entity';
import { DocumentAuditService } from '../document/service/document-audit.service';
import { DocumentReminder } from './models/document-reminder.entity';
import { DocumentReminderStore } from './store/document-reminder.store';

@Injectable()
export class RemindersService {
  constructor(
    private readonly reminders: DocumentReminderStore,
    private readonly documents: DocumentStore,
    private readonly audit: DocumentAuditService,
  ) {}

  async list(ownerUuid: string) {
    const reminders = await this.reminders.listActive(ownerUuid);
    const documents = await this.documents.findOwnedByUuids(
      ownerUuid,
      reminders.map((reminder) => reminder.documentUuid),
    );
    const documentsByUuid = new Map(documents.map((document) => [document.uuid, document]));
    return DocumentReminderListResponseSchema.parse({
      items: reminders.flatMap((reminder) => {
        const document = documentsByUuid.get(reminder.documentUuid);
        return document ? [this.toResponse(reminder, document)] : [];
      }),
    });
  }

  async listForDocument(ownerUuid: string, documentUuid: string) {
    const [reminders, document] = await Promise.all([
      this.reminders.listForDocument(ownerUuid, documentUuid),
      this.requireOwnedDocument(ownerUuid, documentUuid),
    ]);
    const items = reminders
      .map((reminder) => this.toResponse(reminder, document))
      .sort(
        (left, right) =>
          Number(left.completed) - Number(right.completed) ||
          left.reminderDate.localeCompare(right.reminderDate) ||
          left.createdAt.localeCompare(right.createdAt),
      );
    return DocumentReminderListResponseSchema.parse({
      items,
    });
  }

  async create(
    ownerUuid: string,
    documentUuid: string,
    input: CreateDocumentReminderInput,
  ): Promise<DocumentReminderResponse> {
    const document = await this.requireOwnedDocument(ownerUuid, documentUuid);
    const reminder = await this.reminders.create({
      ownerUuid,
      documentUuid,
      reminderDate: input.reminderDate,
      title: input.title,
      note: input.note,
    });
    await this.audit.record({
      documentUuid,
      ownerUuid,
      actorUuid: ownerUuid,
      actorType: 'user',
      eventType: 'reminder-added',
      summary: `Reminder added: ${input.title}`,
      details: {
        reminderUuid: reminder.uuid,
        reminderDate: reminder.reminderDate,
        reminderTitle: reminder.title,
      },
    });
    return this.toResponse(reminder, document);
  }

  async setCompleted(
    ownerUuid: string,
    uuid: string,
    completed: boolean,
  ): Promise<DocumentReminderResponse> {
    const reminder = await this.reminders.findOwned(uuid, ownerUuid);
    if (!reminder) throw new NotFoundException('Reminder not found');
    const document = await this.requireOwnedDocument(ownerUuid, reminder.documentUuid);
    await this.reminders.updateCompleted(uuid, ownerUuid, completed);
    const updated = await this.reminders.findOwned(uuid, ownerUuid);
    if (!updated) throw new NotFoundException('Reminder not found');
    await this.audit.record({
      documentUuid: updated.documentUuid,
      ownerUuid,
      actorUuid: ownerUuid,
      actorType: 'user',
      eventType: completed ? 'reminder-completed' : 'reminder-reopened',
      summary: completed
        ? `Reminder completed: ${updated.title}`
        : `Reminder reopened: ${updated.title}`,
      details: {
        reminderUuid: updated.uuid,
        reminderDate: updated.reminderDate,
        reminderTitle: updated.title,
      },
    });
    return this.toResponse(updated, document);
  }

  async remove(ownerUuid: string, uuid: string): Promise<void> {
    const reminder = await this.reminders.findOwned(uuid, ownerUuid);
    if (!reminder) throw new NotFoundException('Reminder not found');
    await this.requireOwnedDocument(ownerUuid, reminder.documentUuid);
    await this.reminders.removeOwned(uuid, ownerUuid);
    await this.audit.record({
      documentUuid: reminder.documentUuid,
      ownerUuid,
      actorUuid: ownerUuid,
      actorType: 'user',
      eventType: 'reminder-removed',
      summary: `Reminder removed: ${reminder.title}`,
      details: {
        reminderUuid: reminder.uuid,
        reminderDate: reminder.reminderDate,
        reminderTitle: reminder.title,
      },
    });
  }

  private async requireOwnedDocument(ownerUuid: string, documentUuid: string) {
    const document = await this.documents.findOwnedByUuid(ownerUuid, documentUuid);
    if (!document) throw new NotFoundException('Document not found');
    return document;
  }

  private toResponse(reminder: DocumentReminder, document: DocumentEntity) {
    return DocumentReminderSchema.parse({
      uuid: reminder.uuid,
      documentUuid: reminder.documentUuid,
      documentTitle: document.title,
      originalFilename: document.originalFilename,
      reminderDate: reminder.reminderDate,
      title: reminder.title,
      note: reminder.note,
      completed: Boolean(reminder.completedAt),
      createdAt: reminder.createdAt.toISOString(),
      updatedAt: reminder.updatedAt.toISOString(),
    });
  }
}
