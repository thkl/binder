import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  DocumentLink,
  DocumentLinkCandidatesResponseSchema,
  DocumentLinkListResponseSchema,
  DocumentLinkSchema,
  DocumentLinkTargetSchema,
} from '@binder/common';
import { DocumentStore } from '../document/store/document.store';
import { DocumentAuditService } from '../document/service/document-audit.service';
import { DocumentLinkStore } from './store/document-link.store';

@Injectable()
export class DocumentLinksService {
  constructor(
    private readonly links: DocumentLinkStore,
    private readonly documents: DocumentStore,
    private readonly audit: DocumentAuditService,
  ) {}

  async list(ownerUuid: string, documentUuid: string) {
    await this.requireOwnedDocument(ownerUuid, documentUuid);
    const links = await this.links.findForDocument(ownerUuid, documentUuid);
    const linkedUuids = links.map((link) =>
      link.sourceDocumentUuid === documentUuid
        ? link.targetDocumentUuid
        : link.sourceDocumentUuid,
    );
    const documents = await this.documents.findOwnedByUuids(ownerUuid, linkedUuids);
    const documentsByUuid = new Map(documents.map((document) => [document.uuid, document]));

    return DocumentLinkListResponseSchema.parse({
      items: links.flatMap((link) => {
        const outgoing = link.sourceDocumentUuid === documentUuid;
        const linkedDocument = documentsByUuid.get(
          outgoing ? link.targetDocumentUuid : link.sourceDocumentUuid,
        );
        if (!linkedDocument) return [];
        return [
          DocumentLinkSchema.parse({
            uuid: link.uuid,
            linkedDocument: DocumentLinkTargetSchema.parse({
              uuid: linkedDocument.uuid,
              title: linkedDocument.title,
              originalFilename: linkedDocument.originalFilename,
            }),
            direction: outgoing ? 'outgoing' : 'incoming',
            relationship: link.relationship,
            createdAt: link.createdAt.toISOString(),
          }),
        ];
      }),
    });
  }

  async candidates(ownerUuid: string, documentUuid: string, query: string) {
    await this.requireOwnedDocument(ownerUuid, documentUuid);
    const existing = await this.links.findForDocument(ownerUuid, documentUuid);
    const alreadyLinked = new Set(
      existing.map((link) =>
        link.sourceDocumentUuid === documentUuid
          ? link.targetDocumentUuid
          : link.sourceDocumentUuid,
      ),
    );
    const candidates = await this.documents.findOwnedLinkCandidates(
      ownerUuid,
      documentUuid,
      query,
    );
    return DocumentLinkCandidatesResponseSchema.parse({
      items: candidates
        .filter((document) => !alreadyLinked.has(document.uuid))
        .map((document) => ({
          uuid: document.uuid,
          title: document.title,
          originalFilename: document.originalFilename,
        })),
    });
  }

  async create(
    ownerUuid: string,
    documentUuid: string,
    input: { targetDocumentUuid: string; relationship: DocumentLink['relationship'] },
  ) {
    if (documentUuid === input.targetDocumentUuid) {
      throw new ConflictException('A document cannot be linked to itself');
    }
    const [source, target] = await Promise.all([
      this.requireOwnedDocument(ownerUuid, documentUuid),
      this.requireOwnedDocument(ownerUuid, input.targetDocumentUuid),
    ]);
    if (await this.links.findBetween(ownerUuid, documentUuid, input.targetDocumentUuid)) {
      throw new ConflictException('These documents are already linked');
    }

    const link = await this.links.create({
      ownerUuid,
      sourceDocumentUuid: documentUuid,
      targetDocumentUuid: input.targetDocumentUuid,
      relationship: input.relationship,
    });
    await Promise.all([
      this.audit.record({
        documentUuid: source.uuid,
        ownerUuid,
        actorUuid: ownerUuid,
        actorType: 'user',
        eventType: 'link-added',
        summary: `Linked to ${target.title?.trim() || target.originalFilename}`,
        details: {
          linkUuid: link.uuid,
          relatedDocumentUuid: target.uuid,
          relationship: input.relationship,
        },
      }),
      this.audit.record({
        documentUuid: target.uuid,
        ownerUuid,
        actorUuid: ownerUuid,
        actorType: 'user',
        eventType: 'link-added',
        summary: `Linked from ${source.title?.trim() || source.originalFilename}`,
        details: {
          linkUuid: link.uuid,
          relatedDocumentUuid: source.uuid,
          relationship: input.relationship,
        },
      }),
    ]);
    return this.list(ownerUuid, documentUuid);
  }

  async remove(ownerUuid: string, documentUuid: string, linkUuid: string): Promise<void> {
    await this.requireOwnedDocument(ownerUuid, documentUuid);
    const link = await this.links.findOwned(linkUuid, ownerUuid);
    if (
      !link ||
      (link.sourceDocumentUuid !== documentUuid && link.targetDocumentUuid !== documentUuid)
    ) {
      throw new NotFoundException('Document link not found');
    }
    const source = await this.requireOwnedDocument(ownerUuid, link.sourceDocumentUuid);
    const target = await this.requireOwnedDocument(ownerUuid, link.targetDocumentUuid);
    await this.links.removeOwned(linkUuid, ownerUuid);
    await Promise.all([
      this.audit.record({
        documentUuid: source.uuid,
        ownerUuid,
        actorUuid: ownerUuid,
        actorType: 'user',
        eventType: 'link-removed',
        summary: `Removed link to ${target.title?.trim() || target.originalFilename}`,
        details: {
          linkUuid: link.uuid,
          relatedDocumentUuid: target.uuid,
          relationship: link.relationship,
        },
      }),
      this.audit.record({
        documentUuid: target.uuid,
        ownerUuid,
        actorUuid: ownerUuid,
        actorType: 'user',
        eventType: 'link-removed',
        summary: `Removed link from ${source.title?.trim() || source.originalFilename}`,
        details: {
          linkUuid: link.uuid,
          relatedDocumentUuid: source.uuid,
          relationship: link.relationship,
        },
      }),
    ]);
  }

  private async requireOwnedDocument(ownerUuid: string, documentUuid: string) {
    const document = await this.documents.findOwnedByUuid(ownerUuid, documentUuid);
    if (!document) throw new NotFoundException('Document not found');
    return document;
  }
}
