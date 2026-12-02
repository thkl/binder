import {
  Column,
  CreatedAt,
  DataType,
  Default,
  Model,
  PrimaryKey,
  Table,
} from 'sequelize-typescript';
import type { DocumentLinkRelationship } from '@binder/common';

export interface DocumentLinkAttributes {
  uuid: string;
  ownerUuid: string;
  sourceDocumentUuid: string;
  targetDocumentUuid: string;
  relationship: DocumentLinkRelationship;
  createdAt: Date;
}

export type DocumentLinkCreationAttributes = Omit<DocumentLinkAttributes, 'uuid' | 'createdAt'>;

@Table({ tableName: 'document_links', underscored: true, timestamps: false })
export class DocumentLink extends Model<DocumentLinkAttributes, DocumentLinkCreationAttributes> {
  @PrimaryKey
  @Default(DataType.UUIDV4)
  @Column({ field: 'id', type: DataType.UUID })
  declare uuid: string;

  @Column({ field: 'owner_id', type: DataType.UUID, allowNull: false })
  declare ownerUuid: string;

  @Column({ field: 'source_document_id', type: DataType.UUID, allowNull: false })
  declare sourceDocumentUuid: string;

  @Column({ field: 'target_document_id', type: DataType.UUID, allowNull: false })
  declare targetDocumentUuid: string;

  @Column({ type: DataType.STRING(32), allowNull: false })
  declare relationship: DocumentLinkRelationship;

  @CreatedAt
  @Column({ field: 'created_at', type: DataType.DATE })
  declare readonly createdAt: Date;
}
