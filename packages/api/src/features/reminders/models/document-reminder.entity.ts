import {
  Column,
  CreatedAt,
  DataType,
  Default,
  Model,
  PrimaryKey,
  Table,
  UpdatedAt,
} from 'sequelize-typescript';

export interface DocumentReminderAttributes {
  uuid: string;
  ownerUuid: string;
  documentUuid: string;
  reminderDate: string;
  title: string;
  note: string;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type DocumentReminderCreationAttributes = Omit<
  DocumentReminderAttributes,
  'uuid' | 'createdAt' | 'updatedAt' | 'completedAt'
>;

@Table({ tableName: 'document_reminders', underscored: true, timestamps: true })
export class DocumentReminder extends Model<
  DocumentReminderAttributes,
  DocumentReminderCreationAttributes
> {
  @PrimaryKey
  @Default(DataType.UUIDV4)
  @Column({ field: 'id', type: DataType.UUID })
  declare uuid: string;

  @Column({ field: 'owner_id', type: DataType.UUID, allowNull: false })
  declare ownerUuid: string;

  @Column({ field: 'document_id', type: DataType.UUID, allowNull: false })
  declare documentUuid: string;

  @Column({ field: 'reminder_date', type: DataType.DATEONLY, allowNull: false })
  declare reminderDate: string;

  @Column({ type: DataType.STRING(160), allowNull: false })
  declare title: string;

  @Column({ type: DataType.STRING(500), allowNull: false, defaultValue: '' })
  declare note: string;

  @Column({ field: 'completed_at', type: DataType.DATE, allowNull: true })
  declare completedAt: Date | null;

  @CreatedAt
  @Column({ field: 'created_at', type: DataType.DATE })
  declare createdAt: Date;

  @UpdatedAt
  @Column({ field: 'updated_at', type: DataType.DATE })
  declare updatedAt: Date;
}
