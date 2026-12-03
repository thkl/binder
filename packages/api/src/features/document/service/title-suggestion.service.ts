import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import {
  CreateIssuerInputSchema,
  DocumentLinkRelationshipSchema,
  DocumentTitleSuggestion,
  DocumentTitleSuggestionSchema,
  SuggestedDocumentLink,
} from '@binder/common';
import { ApplicationSettingsService } from '../../settings/service/application-settings.service';
import { DocumentPage } from '../models/document-page.entity';
import { DocumentStore } from '../store/document.store';
import { BinderLogger } from '../../../shared/service/logger.helper';
import { MetadataService } from '../../metadata/service/metadata.service';
import { IssuerService } from '../../issuer/service/issuer.service';
import { AiProviderService } from '../../ai-provider/service/ai-provider.service';
import { ClassificationFeedbackService } from '../../classification-feedback/service/classification-feedback.service';
import { parseAiProviderError } from '../../ai-provider/service/provider-error';
import { DocumentLinkStore } from '../../document-links/store/document-link.store';

const ProviderResponseSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
});

const UuidSchema = z.uuid();

type SuggestionRecord = Record<string, unknown>;

@Injectable()
export class TitleSuggestionService {
  private readonly logger = new BinderLogger(TitleSuggestionService.name);

  constructor(
    private readonly documents: DocumentStore,
    private readonly settings: ApplicationSettingsService,
    private readonly metadata: MetadataService,
    private readonly issuers: IssuerService,
    private readonly aiProviders: AiProviderService,
    private readonly feedback: ClassificationFeedbackService,
    private readonly links: DocumentLinkStore,
  ) {}

  async suggest(ownerUuid: string, documentUuid: string): Promise<DocumentTitleSuggestion> {
    const document = await this.documents.findOwnedByUuid(ownerUuid, documentUuid);
    if (!document) throw new NotFoundException('Document not found');

    const enabled =
      (await this.settings.get('ai.titleSuggestions.enabled', 'false'))?.toLowerCase() === 'true';
    const automaticClassification =
      (await this.settings.get('ai.automaticClassification.enabled', 'false'))?.toLowerCase() ===
      'true';
    const provider = await this.aiProviders.resolve('assistant');
    if ((!enabled && !automaticClassification) || !provider) {
      throw new BadRequestException('AI title suggestions are not configured');
    }
    const { endpoint, model, apiKey } = {
      endpoint: provider.assistantEndpoint,
      model: provider.assistantModel,
      apiKey: provider.apiKey,
    };
    const analysisPrompt = await this.settings.get(
      'ai.documentAnalysis.prompt',
      'Classify the document and create a concise human-readable title. Use only the supplied document types, categories, tags, and metadata keys. Never invent UUIDs, tags, types, categories, or custom keys. Use null or [] when uncertain. Return only the requested JSON object; never include markdown.',
    );
    const pages = await DocumentPage.findAll({
      where: { documentUuid },
      order: [['segmentIndex', 'ASC']],
      limit: 12,
    });
    const extractedText = pages
      .map((page) => page.text)
      .join('\n\n')
      .slice(0, 12_000);
    const linkContext = await this.linkSuggestionContext(ownerUuid, documentUuid);
    const vocabulary = await this.metadata.listForAnalysis(ownerUuid);
    const definitions = await this.metadata.listDefinitions(ownerUuid);
    const issuerList = await this.issuers.list(ownerUuid);
    const allowedIssuers = issuerList.items.map((issuer) => ({
      uuid: issuer.uuid,
      name: issuer.name,
      address: issuer.address,
      zipCode: issuer.zipCode,
      city: issuer.city,
      country: issuer.country,
      custom: issuer.custom,
    }));
    this.logger.info('Requesting document metadata suggestion', {
      documentUuid,
      model,
      provider: provider.name,
      textLength: extractedText.length,
      issuerCount: allowedIssuers.length,
      linkedDocumentCandidateCount: linkContext.targets.length,
    });
    const requestBody = JSON.stringify({
      ...provider.assistantRequestOptions,
      model,
      temperature: provider.temperature,
      messages: [
        {
          role: 'system',
          content: `${analysisPrompt}\n\nReturn one valid JSON object with exactly these keys: suggestedTitle, confidence, issuerUuid, suggestedIssuer, documentTypeUuid, categoryUuid, tagUuids, custom, and suggestedLinks. confidence must be a JSON number between 0 and 1 representing how strongly the document evidence supports the complete metadata suggestion; use higher values for clear evidence and use 0 only when there is no useful evidence. Do not return a percentage. The title must be at most 255 characters. If a supplied issuer clearly matches the document, return its UUID in issuerUuid and set suggestedIssuer to null. If no supplied issuer matches and the document provides clear issuer evidence, set issuerUuid to null and return suggestedIssuer with name, address, zipCode, city, country, and custom; use null for unknown text fields and {} for custom when none is supported. Never invent issuer details. If the issuer is unclear, use null for both issuer fields. Select issuerUuid only from the supplied issuers.\n\nFor suggestedLinks, recommend up to 5 links only when the current document clearly matches a confirmed link example. Each item must have targetDocumentUuid, relationship, confidence, and reason. Use only a targetDocumentUuid from the supplied allowed target documents and only one of these relationship values: related, payment-for, warranty-for, evidence-for, supersedes. A confirmed example shows an existing link from its source document to its target document. Suggest the same target and relationship for the current document only when the source example is meaningfully similar; recurring payments to the same contract are a good match. Do not suggest a link merely because a target is available. If there is no strong match, return an empty suggestedLinks array. Do not return target names or filenames; they are added from trusted document data. Never invent UUIDs or metadata keys. Never include markdown.`,
        },
        {
          role: 'user',
          content: `Original filename: ${document.originalFilename}\nCurrent title: ${document.title ?? ''}\nAllowed issuers: ${JSON.stringify(allowedIssuers)}\nAllowed document types: ${JSON.stringify(vocabulary.documentTypes.map((item) => ({ uuid: item.uuid, name: item.name, translations: item.translations })))}\nAllowed categories: ${JSON.stringify(vocabulary.categories.map((item) => ({ uuid: item.uuid, name: item.name, translations: item.translations })))}\nAllowed tags: ${JSON.stringify(vocabulary.tags.map((item) => ({ uuid: item.uuid, name: item.name, translations: item.translations })))}\nAllowed custom metadata definitions: ${JSON.stringify(definitions.items.map((item) => ({ key: item.key, label: item.label, type: item.type, options: item.options })))}\nConfirmed link examples (each is a user-created source-to-target link): ${JSON.stringify(linkContext.examples)}\nAllowed target documents for suggested links: ${JSON.stringify(linkContext.targets)}\nExtracted document text:\n${extractedText}`,
        },
      ],
    });
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: requestBody,
    });

    if (!response.ok) {
      const providerError = parseAiProviderError(
        await response.text(),
        `AI provider returned HTTP ${response.status}`,
      );
      this.logger.error(
        `AI provider request failed: ${JSON.stringify({
          documentUuid,
          provider: provider.name,
          model,
          status: response.status,
          error: providerError,
        })}`,
      );
      throw new Error(`AI provider returned HTTP ${response.status}`);
    }
    const body = ProviderResponseSchema.parse(await response.json());
    const content = body.choices[0].message.content
      .trim()
      .replace(/^```json\s*/i, '')
      .replace(/\s*```$/, '');
    const rawSuggestion = JSON.parse(content) as unknown;
    const invalidFields: string[] = [];
    const raw = isSuggestionRecord(rawSuggestion) ? rawSuggestion : {};
    if (!isSuggestionRecord(rawSuggestion)) invalidFields.push('suggestion');

    const fallbackTitle = document.title?.trim() || document.originalFilename;
    const suggestedTitle =
      typeof raw.suggestedTitle === 'string' && raw.suggestedTitle.trim()
        ? raw.suggestedTitle.trim().slice(0, 255)
        : fallbackTitle.slice(0, 255);
    const confidence = parseConfidence(raw.confidence, invalidFields);
    let issuerUuid = parseUuid(raw.issuerUuid, 'issuerUuid', invalidFields);
    let suggestedIssuer = parseSuggestedIssuer(raw.suggestedIssuer, invalidFields);
    const documentTypeUuid = parseUuid(raw.documentTypeUuid, 'documentTypeUuid', invalidFields);
    const categoryUuid = parseUuid(raw.categoryUuid, 'categoryUuid', invalidFields);
    const tagUuids = parseUuidArray(raw.tagUuids, 'tagUuids', invalidFields);
    const custom = parseCustom(raw.custom, invalidFields);
    const suggestedLinks = parseSuggestedLinks(
      raw.suggestedLinks,
      new Set(linkContext.targets.map((target) => target.uuid)),
      documentUuid,
      invalidFields,
    );
    const allowedIssuerUuids = new Set(allowedIssuers.map((issuer) => issuer.uuid));
    if (!issuerUuid || !allowedIssuerUuids.has(issuerUuid)) issuerUuid = null;
    if (issuerUuid) suggestedIssuer = null;
    if (suggestedIssuer) {
      const existing = findMatchingIssuer(suggestedIssuer, allowedIssuers);
      if (existing) {
        issuerUuid = existing.uuid;
        suggestedIssuer = null;
      }
    }
    const suggestion = DocumentTitleSuggestionSchema.parse({
      suggestedTitle,
      confidence,
      issuerUuid,
      suggestedIssuer,
      documentTypeUuid,
      categoryUuid,
      tagUuids,
      custom,
      suggestedLinks,
    });
    if (invalidFields.length > 0) {
      this.logger.warn('AI returned invalid optional metadata; discarded invalid fields', {
        documentUuid,
        fields: [...new Set(invalidFields)],
      });
    }
    const allowedTypeUuids = new Set(vocabulary.documentTypes.map((item) => item.uuid));
    const allowedCategoryUuids = new Set(vocabulary.categories.map((item) => item.uuid));
    const allowedTagUuids = new Set(vocabulary.tags.map((item) => item.uuid));
    const allowedDefinitions = new Map(definitions.items.map((item) => [item.key, item]));
    const safeCustom = Object.fromEntries(
      Object.entries(suggestion.custom).filter(([key]) => allowedDefinitions.has(key)),
    );
    const safeSuggestion: DocumentTitleSuggestion = {
      ...suggestion,
      issuerUuid:
        suggestion.issuerUuid && allowedIssuerUuids.has(suggestion.issuerUuid)
          ? suggestion.issuerUuid
          : null,
      documentTypeUuid:
        suggestion.documentTypeUuid && allowedTypeUuids.has(suggestion.documentTypeUuid)
          ? suggestion.documentTypeUuid
          : null,
      categoryUuid:
        suggestion.categoryUuid && allowedCategoryUuids.has(suggestion.categoryUuid)
          ? suggestion.categoryUuid
          : null,
      tagUuids: suggestion.tagUuids.filter((uuid) => allowedTagUuids.has(uuid)),
      custom: safeCustom,
      suggestedLinks: suggestion.suggestedLinks.flatMap((link) => {
        const target = linkContext.targetByUuid.get(link.targetDocumentUuid);
        return target
          ? [
              {
                ...link,
                targetTitle: target.title,
                targetOriginalFilename: target.originalFilename,
              },
            ]
          : [];
      }),
    };
    let finalSuggestion = safeSuggestion;
    try {
      finalSuggestion = await this.feedback.applyToSuggestion(
        ownerUuid,
        documentUuid,
        safeSuggestion,
      );
    } catch (error) {
      this.logger.warn(
        `Unable to apply classification feedback for ${documentUuid}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    this.logger.info('Document metadata suggestion received', {
      documentUuid,
      confidence: finalSuggestion.confidence,
      classificationSource: finalSuggestion.classificationSource,
      feedbackFields: finalSuggestion.feedbackFields,
      hasIssuer: Boolean(finalSuggestion.issuerUuid),
      hasType: Boolean(finalSuggestion.documentTypeUuid),
      hasCategory: Boolean(finalSuggestion.categoryUuid),
      tagCount: finalSuggestion.tagUuids.length,
      customFieldCount: Object.keys(finalSuggestion.custom).length,
      suggestedLinkCount: finalSuggestion.suggestedLinks.length,
    });
    await document.update({ aiSuggestion: finalSuggestion });
    return finalSuggestion;
  }

  private async linkSuggestionContext(ownerUuid: string, documentUuid: string) {
    const recentLinks = await this.links.findRecentForOwner(ownerUuid, 200);
    const alreadyLinkedTargetUuids = new Set(
      recentLinks
        .filter(
          (link) =>
            link.sourceDocumentUuid === documentUuid || link.targetDocumentUuid === documentUuid,
        )
        .map((link) =>
          link.sourceDocumentUuid === documentUuid
            ? link.targetDocumentUuid
            : link.sourceDocumentUuid,
        ),
    );
    const eligibleLinks = recentLinks.filter(
      (link) =>
        link.sourceDocumentUuid !== documentUuid && link.targetDocumentUuid !== documentUuid,
    );
    const documentUuids = [
      ...new Set(
        eligibleLinks.flatMap((link) => [link.sourceDocumentUuid, link.targetDocumentUuid]),
      ),
    ];
    const documents = await this.documents.findOwnedByUuids(ownerUuid, documentUuids);
    const documentsByUuid = new Map(documents.map((item) => [item.uuid, item]));
    const patterns = new Map<
      string,
      {
        target: NonNullable<ReturnType<typeof documentsByUuid.get>>;
        relationship: string;
        sourceExamples: Array<{ title: string; originalFilename: string }>;
      }
    >();

    for (const link of eligibleLinks) {
      const source = documentsByUuid.get(link.sourceDocumentUuid);
      const target = documentsByUuid.get(link.targetDocumentUuid);
      if (!source || !target) continue;
      const key = `${target.uuid}:${link.relationship}`;
      const pattern = patterns.get(key) ?? {
        target,
        relationship: link.relationship,
        sourceExamples: [],
      };
      if (pattern.sourceExamples.length < 3) {
        pattern.sourceExamples.push({
          title: source.title?.trim() || source.originalFilename,
          originalFilename: source.originalFilename,
        });
      }
      patterns.set(key, pattern);
    }

    const selectedPatterns = [...patterns.values()]
      .filter((pattern) => !alreadyLinkedTargetUuids.has(pattern.target.uuid))
      .slice(0, 40);
    const targets = [
      ...new Map(
        selectedPatterns.map(({ target }) => [
          target.uuid,
          {
            uuid: target.uuid,
            title: target.title,
            originalFilename: target.originalFilename,
          },
        ]),
      ).values(),
    ];

    return {
      targets,
      targetByUuid: new Map(targets.map((target) => [target.uuid, target])),
      examples: selectedPatterns.map((pattern) => ({
        targetDocumentUuid: pattern.target.uuid,
        targetTitle: pattern.target.title,
        targetOriginalFilename: pattern.target.originalFilename,
        relationship: pattern.relationship,
        sourceExamples: pattern.sourceExamples,
      })),
    };
  }
}

function isSuggestionRecord(value: unknown): value is SuggestionRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseConfidence(value: unknown, invalidFields: string[]): number {
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  if (!Number.isFinite(parsed)) {
    if (value !== undefined && value !== null) invalidFields.push('confidence');
    return 0;
  }
  return Math.min(1, Math.max(0, parsed));
}

function parseUuid(value: unknown, field: string, invalidFields: string[]): string | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = UuidSchema.safeParse(value);
  if (!parsed.success) {
    invalidFields.push(field);
    return null;
  }
  return parsed.data;
}

function parseUuidArray(value: unknown, field: string, invalidFields: string[]): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    invalidFields.push(field);
    return [];
  }

  const result: string[] = [];
  for (const item of value) {
    const parsed = UuidSchema.safeParse(item);
    if (parsed.success) result.push(parsed.data);
    else invalidFields.push(`${field}[]`);
  }
  return [...new Set(result)];
}

function parseCustom(value: unknown, invalidFields: string[]): SuggestionRecord {
  if (value === undefined || value === null) return {};
  if (!isSuggestionRecord(value)) {
    invalidFields.push('custom');
    return {};
  }
  return value;
}

function parseSuggestedLinks(
  value: unknown,
  allowedTargetUuids: Set<string>,
  currentDocumentUuid: string,
  invalidFields: string[],
): SuggestedDocumentLink[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    invalidFields.push('suggestedLinks');
    return [];
  }

  const parsedLinks: SuggestedDocumentLink[] = [];
  const seen = new Set<string>();
  for (const item of value.slice(0, 5)) {
    if (!isSuggestionRecord(item)) {
      invalidFields.push('suggestedLinks[]');
      continue;
    }
    const targetDocumentUuid = parseUuid(
      item.targetDocumentUuid,
      'suggestedLinks[].targetDocumentUuid',
      invalidFields,
    );
    const parsedRelationship = DocumentLinkRelationshipSchema.safeParse(item.relationship);
    if (!parsedRelationship.success) invalidFields.push('suggestedLinks[].relationship');
    if (
      !targetDocumentUuid ||
      targetDocumentUuid === currentDocumentUuid ||
      !allowedTargetUuids.has(targetDocumentUuid) ||
      !parsedRelationship.success
    ) {
      invalidFields.push('suggestedLinks[]');
      continue;
    }

    const confidence = parseConfidence(item.confidence, invalidFields);
    if (confidence < 0.6) continue;
    const reason = typeof item.reason === 'string' ? item.reason.trim().slice(0, 500) : '';
    const key = `${targetDocumentUuid}:${parsedRelationship.data}`;
    if (seen.has(key)) continue;
    seen.add(key);
    parsedLinks.push({
      targetDocumentUuid,
      targetTitle: null,
      targetOriginalFilename: null,
      relationship: parsedRelationship.data,
      confidence,
      reason,
    });
  }
  return parsedLinks;
}

function parseSuggestedIssuer(value: unknown, invalidFields: string[]) {
  if (value === undefined || value === null) return null;
  const parsed = CreateIssuerInputSchema.omit({ folderUuid: true }).safeParse(value);
  if (!parsed.success) {
    invalidFields.push('suggestedIssuer');
    return null;
  }
  return parsed.data;
}

function findMatchingIssuer(
  candidate: NonNullable<DocumentTitleSuggestion['suggestedIssuer']>,
  issuers: Array<{
    uuid: string;
    name: string;
    address: string | null;
    zipCode: string | null;
    city: string | null;
    country: string | null;
  }>,
) {
  const normalize = (value: string | null | undefined) => value?.trim().toLocaleLowerCase() ?? '';
  return issuers.find(
    (issuer) =>
      normalize(issuer.name) === normalize(candidate.name) &&
      (['address', 'zipCode', 'city', 'country'] as const).every(
        (field) => !candidate[field] || normalize(issuer[field]) === normalize(candidate[field]),
      ),
  );
}
