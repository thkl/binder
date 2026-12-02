import { HttpClient } from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';
import {
  ApiResponse,
  CreateDocumentReminderInput,
  DocumentReminder,
  DocumentReminderListResponseSchema,
  DocumentReminderSchema,
} from '@binder/common';
import { firstValueFrom } from 'rxjs';
import { ApplicationService } from '../../../common/application.service';

@Injectable({ providedIn: 'root' })
export class RemindersService {
  readonly items = signal<DocumentReminder[]>([]);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);

  private readonly http = inject(HttpClient);
  private readonly application = inject(ApplicationService);

  async refresh(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const response = await firstValueFrom(
        this.http.get<ApiResponse<unknown>>(this.application.getApiUrl('v1', 'reminders'), {
          withCredentials: true,
        }),
      );
      this.items.set(DocumentReminderListResponseSchema.parse(response.data).items);
    } catch (error) {
      this.error.set(this.errorMessage(error));
    } finally {
      this.loading.set(false);
    }
  }

  async forDocument(documentUuid: string): Promise<DocumentReminder[]> {
    const response = await firstValueFrom(
      this.http.get<ApiResponse<unknown>>(
        this.application.getApiUrl('v1', `reminders/documents/${documentUuid}`),
        { withCredentials: true },
      ),
    );
    return DocumentReminderListResponseSchema.parse(response.data).items;
  }

  async create(
    documentUuid: string,
    input: CreateDocumentReminderInput,
  ): Promise<DocumentReminder> {
    const response = await firstValueFrom(
      this.http.post<ApiResponse<unknown>>(
        this.application.getApiUrl('v1', `reminders/documents/${documentUuid}`),
        input,
        { withCredentials: true },
      ),
    );
    const reminder = DocumentReminderSchema.parse(response.data);
    await this.refresh();
    return reminder;
  }

  async setCompleted(uuid: string, completed: boolean): Promise<DocumentReminder> {
    const response = await firstValueFrom(
      this.http.put<ApiResponse<unknown>>(
        this.application.getApiUrl('v1', `reminders/${uuid}`),
        { completed },
        { withCredentials: true },
      ),
    );
    const reminder = DocumentReminderSchema.parse(response.data);
    await this.refresh();
    return reminder;
  }

  async remove(uuid: string): Promise<void> {
    await firstValueFrom(
      this.http.delete<ApiResponse<unknown>>(
        this.application.getApiUrl('v1', `reminders/${uuid}`),
        { withCredentials: true },
      ),
    );
    await this.refresh();
  }

  private errorMessage(error: unknown): string {
    if (typeof error === 'object' && error && 'message' in error) {
      return String(error.message);
    }
    return 'Could not load reminders';
  }
}
