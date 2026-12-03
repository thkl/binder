import { Injectable } from '@nestjs/common';
import { Op } from 'sequelize';
import { BaseCrudStore } from '../../../shared/datastore/base-crud.store';
import { DocumentLink } from '../models/document-link.entity';

@Injectable()
export class DocumentLinkStore extends BaseCrudStore<DocumentLink> {
  constructor() {
    super(DocumentLink);
    this.registerIdField('uuid');
  }

  findForDocument(ownerUuid: string, documentUuid: string): Promise<DocumentLink[]> {
    return this.model.findAll({
      where: {
        ownerUuid,
        [Op.or]: [{ sourceDocumentUuid: documentUuid }, { targetDocumentUuid: documentUuid }],
      },
      order: [
        ['createdAt', 'DESC'],
        ['uuid', 'ASC'],
      ],
    });
  }

  findRecentForOwner(ownerUuid: string, limit = 200): Promise<DocumentLink[]> {
    return this.model.findAll({
      where: { ownerUuid },
      order: [
        ['createdAt', 'DESC'],
        ['uuid', 'ASC'],
      ],
      limit: Math.max(1, Math.min(500, limit)),
    });
  }

  findBetween(
    ownerUuid: string,
    firstDocumentUuid: string,
    secondDocumentUuid: string,
  ): Promise<DocumentLink | null> {
    return this.model.findOne({
      where: {
        ownerUuid,
        [Op.or]: [
          { sourceDocumentUuid: firstDocumentUuid, targetDocumentUuid: secondDocumentUuid },
          { sourceDocumentUuid: secondDocumentUuid, targetDocumentUuid: firstDocumentUuid },
        ],
      },
    });
  }

  findOwned(uuid: string, ownerUuid: string): Promise<DocumentLink | null> {
    return this.model.findOne({ where: { uuid, ownerUuid } });
  }

  async removeOwned(uuid: string, ownerUuid: string): Promise<number> {
    return this.model.destroy({ where: { uuid, ownerUuid } });
  }
}
