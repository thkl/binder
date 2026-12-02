import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import {
  ApiResponse,
  CreateDocumentLinkInput,
  DocumentLink,
  DocumentLinkCandidatesResponseSchema,
  DocumentLinkListResponseSchema,
} from '@binder/common';
import { firstValueFrom } from 'rxjs';
import { ApplicationService } from '../../../common/application.service';

@Injectable({ providedIn: 'root' })
export class DocumentLinksService {
  private readonly http = inject(HttpClient);
  private readonly application = inject(ApplicationService);

  async list(documentUuid: string): Promise<DocumentLink[]> {
    const response = await firstValueFrom(
      this.http.get<ApiResponse<unknown>>(
        this.application.getApiUrl('v1', `documents/${documentUuid}/links`),
        { withCredentials: true },
      ),
    );
    return DocumentLinkListResponseSchema.parse(response.data).items;
  }

  async candidates(documentUuid: string, query: string) {
    const response = await firstValueFrom(
      this.http.get<ApiResponse<unknown>>(
        this.application.getApiUrl(
          'v1',
          `documents/${documentUuid}/link-candidates?q=${encodeURIComponent(query)}`,
        ),
        { withCredentials: true },
      ),
    );
    return DocumentLinkCandidatesResponseSchema.parse(response.data).items;
  }

  async create(documentUuid: string, input: CreateDocumentLinkInput): Promise<DocumentLink[]> {
    const response = await firstValueFrom(
      this.http.post<ApiResponse<unknown>>(
        this.application.getApiUrl('v1', `documents/${documentUuid}/links`),
        input,
        { withCredentials: true },
      ),
    );
    return DocumentLinkListResponseSchema.parse(response.data).items;
  }

  async remove(documentUuid: string, linkUuid: string): Promise<void> {
    await firstValueFrom(
      this.http.delete<ApiResponse<unknown>>(
        this.application.getApiUrl('v1', `documents/${documentUuid}/links/${linkUuid}`),
        { withCredentials: true },
      ),
    );
  }
}
