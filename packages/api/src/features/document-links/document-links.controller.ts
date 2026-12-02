import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  CreateDocumentLinkInputSchema,
  DocumentLinkCandidatesQuerySchema,
} from '@binder/common';
import { AuthenticationGuard } from '../authentication/guards/authentication.guard';
import { CurrentUser, ScopedUser } from '../authentication/decorators/current-user.decorator';
import { DocumentLinksService } from './document-links.service';

@Controller('documents')
@UseGuards(AuthenticationGuard)
export class DocumentLinksController {
  constructor(private readonly links: DocumentLinksService) {}

  @Get(':uuid/links')
  async list(@Param('uuid') uuid: string, @CurrentUser() user: ScopedUser) {
    return { data: await this.links.list(user.userId, uuid) };
  }

  @Get(':uuid/link-candidates')
  async candidates(
    @Param('uuid') uuid: string,
    @Query() query: Record<string, unknown>,
    @CurrentUser() user: ScopedUser,
  ) {
    const input = DocumentLinkCandidatesQuerySchema.parse(query);
    return { data: await this.links.candidates(user.userId, uuid, input.q) };
  }

  @Post(':uuid/links')
  async create(
    @Param('uuid') uuid: string,
    @Body() body: unknown,
    @CurrentUser() user: ScopedUser,
  ) {
    const input = CreateDocumentLinkInputSchema.parse(body);
    return {
      data: await this.links.create(user.userId, uuid, input),
    };
  }

  @Delete(':uuid/links/:linkUuid')
  async remove(
    @Param('uuid') uuid: string,
    @Param('linkUuid') linkUuid: string,
    @CurrentUser() user: ScopedUser,
  ) {
    await this.links.remove(user.userId, uuid, linkUuid);
    return { data: null };
  }
}
