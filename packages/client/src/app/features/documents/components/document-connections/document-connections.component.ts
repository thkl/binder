import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import type {
  DocumentLink,
  DocumentLinkRelationship,
  DocumentLinkTarget,
  DocumentReminder,
} from '@binder/common';
import { I18nService, TranslatePipe } from '../../../../common/i18n/i18n.service';
import { DocumentLinksService } from '../../services/document-links.service';
import { RemindersService } from '../../services/reminders.service';

@Component({
  selector: 'binder-document-connections',
  standalone: true,
  imports: [TranslatePipe],
  templateUrl: './document-connections.component.html',
  styleUrl: './document-connections.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DocumentConnectionsComponent implements OnDestroy {
  readonly documentUuid = input.required<string>();
  readonly linkedDocumentSelected = output<string>();
  readonly links = signal<DocumentLink[]>([]);
  readonly reminders = signal<DocumentReminder[]>([]);
  readonly candidates = signal<DocumentLinkTarget[]>([]);
  readonly candidateQuery = signal('');
  readonly candidateUuid = signal('');
  readonly relationship = signal<DocumentLinkRelationship>('related');
  readonly reminderDate = signal(this.today());
  readonly reminderTitle = signal('');
  readonly reminderNote = signal('');
  readonly loading = signal(false);
  readonly candidateLoading = signal(false);
  readonly savingLink = signal(false);
  readonly savingReminder = signal(false);
  readonly error = signal<string | null>(null);

  readonly relations: DocumentLinkRelationship[] = [
    'related',
    'payment-for',
    'warranty-for',
    'evidence-for',
    'supersedes',
  ];

  private readonly linkService = inject(DocumentLinksService);
  private readonly remindersService = inject(RemindersService);
  private readonly i18n = inject(I18nService);
  private candidateTimer?: ReturnType<typeof setTimeout>;
  private candidateRequest = 0;
  private readonly loadEffect = effect(() => {
    const uuid = this.documentUuid();
    void this.load(uuid);
  });

  ngOnDestroy(): void {
    if (this.candidateTimer) clearTimeout(this.candidateTimer);
  }

  onCandidateQueryInput(event: Event): void {
    const query = (event.target as HTMLInputElement).value;
    this.candidateQuery.set(query);
    this.candidateUuid.set('');
    this.candidates.set([]);
    if (this.candidateTimer) clearTimeout(this.candidateTimer);
    if (query.trim().length < 2) return;
    this.candidateTimer = setTimeout(() => void this.loadCandidates(query.trim()), 250);
  }

  async addLink(): Promise<void> {
    const targetDocumentUuid = this.candidateUuid();
    if (!targetDocumentUuid) return;
    this.savingLink.set(true);
    this.error.set(null);
    try {
      this.links.set(
        await this.linkService.create(this.documentUuid(), {
          targetDocumentUuid,
          relationship: this.relationship(),
        }),
      );
      this.candidateQuery.set('');
      this.candidateUuid.set('');
      this.candidates.set([]);
    } catch (error) {
      this.error.set(this.errorMessage(error));
    } finally {
      this.savingLink.set(false);
    }
  }

  async removeLink(link: DocumentLink): Promise<void> {
    this.error.set(null);
    try {
      await this.linkService.remove(this.documentUuid(), link.uuid);
      this.links.update((items) => items.filter((item) => item.uuid !== link.uuid));
    } catch (error) {
      this.error.set(this.errorMessage(error));
    }
  }

  async addReminder(): Promise<void> {
    const title = this.reminderTitle().trim();
    if (!title || !this.reminderDate()) return;
    this.savingReminder.set(true);
    this.error.set(null);
    try {
      await this.remindersService.create(this.documentUuid(), {
        reminderDate: this.reminderDate(),
        title,
        note: this.reminderNote().trim(),
      });
      this.reminderTitle.set('');
      this.reminderNote.set('');
      this.reminderDate.set(this.today());
      await this.loadReminders(this.documentUuid());
    } catch (error) {
      this.error.set(this.errorMessage(error));
    } finally {
      this.savingReminder.set(false);
    }
  }

  async setReminderCompleted(reminder: DocumentReminder, completed: boolean): Promise<void> {
    this.error.set(null);
    try {
      const updated = await this.remindersService.setCompleted(reminder.uuid, completed);
      this.reminders.update((items) =>
        items.map((item) => (item.uuid === reminder.uuid ? updated : item)),
      );
    } catch (error) {
      this.error.set(this.errorMessage(error));
    }
  }

  async removeReminder(reminder: DocumentReminder): Promise<void> {
    this.error.set(null);
    try {
      await this.remindersService.remove(reminder.uuid);
      this.reminders.update((items) => items.filter((item) => item.uuid !== reminder.uuid));
    } catch (error) {
      this.error.set(this.errorMessage(error));
    }
  }

  relationLabel(link: DocumentLink): string {
    const relation = link.relationship;
    const key =
      link.direction === 'outgoing'
        ? relation
        : relation === 'payment-for'
          ? 'paid-by'
          : relation === 'warranty-for'
            ? 'has-warranty'
            : relation === 'evidence-for'
              ? 'supported-by'
              : relation === 'supersedes'
                ? 'superseded-by'
                : 'related';
    return this.i18n.t(`documentLinks.relation.${key}`);
  }

  formatDate(date: string): string {
    return new Date(`${date}T12:00:00`).toLocaleDateString(this.i18n.language());
  }

  isOverdue(date: string, completed: boolean): boolean {
    return !completed && date < this.today();
  }

  private async load(documentUuid: string): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    await Promise.all([this.loadLinks(documentUuid), this.loadReminders(documentUuid)]);
    this.loading.set(false);
  }

  private async loadLinks(documentUuid: string): Promise<void> {
    try {
      this.links.set(await this.linkService.list(documentUuid));
    } catch (error) {
      this.error.set(this.errorMessage(error));
    }
  }

  private async loadReminders(documentUuid: string): Promise<void> {
    try {
      this.reminders.set(await this.remindersService.forDocument(documentUuid));
    } catch (error) {
      this.error.set(this.errorMessage(error));
    }
  }

  private async loadCandidates(query: string): Promise<void> {
    const request = ++this.candidateRequest;
    this.candidateLoading.set(true);
    try {
      const candidates = await this.linkService.candidates(this.documentUuid(), query);
      if (request === this.candidateRequest) this.candidates.set(candidates);
    } catch (error) {
      if (request === this.candidateRequest) this.error.set(this.errorMessage(error));
    } finally {
      if (request === this.candidateRequest) this.candidateLoading.set(false);
    }
  }

  private today(): string {
    const date = new Date();
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  private errorMessage(error: unknown): string {
    if (typeof error === 'object' && error && 'message' in error) {
      return String(error.message);
    }
    return this.i18n.t('documentLinks.error');
  }
}
