CREATE TABLE document_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source_document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    target_document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    relationship VARCHAR(32) NOT NULL CHECK (relationship IN ('related', 'payment-for', 'warranty-for', 'evidence-for', 'supersedes')),
    created_at TIMESTAMP(6) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (source_document_id <> target_document_id)
);

CREATE UNIQUE INDEX document_links_pair_unique_idx
    ON document_links(owner_id, LEAST(source_document_id, target_document_id), GREATEST(source_document_id, target_document_id));

CREATE INDEX document_links_source_idx ON document_links(owner_id, source_document_id);
CREATE INDEX document_links_target_idx ON document_links(owner_id, target_document_id);

CREATE TABLE document_reminders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    reminder_date DATE NOT NULL,
    title VARCHAR(160) NOT NULL,
    note VARCHAR(500) NOT NULL DEFAULT '',
    completed_at TIMESTAMP(6) WITH TIME ZONE,
    created_at TIMESTAMP(6) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP(6) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX document_reminders_owner_date_idx
    ON document_reminders(owner_id, reminder_date, id) WHERE completed_at IS NULL;
CREATE INDEX document_reminders_document_idx ON document_reminders(owner_id, document_id, reminder_date);
