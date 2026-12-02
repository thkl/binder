import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  CreateDocumentReminderInputSchema,
  UpdateDocumentReminderInputSchema,
} from '@binder/common';
import { AuthenticationGuard } from '../authentication/guards/authentication.guard';
import { CurrentUser, ScopedUser } from '../authentication/decorators/current-user.decorator';
import { RemindersService } from './reminders.service';

@Controller('reminders')
@UseGuards(AuthenticationGuard)
export class RemindersController {
  constructor(private readonly reminders: RemindersService) {}

  @Get()
  async list(@CurrentUser() user: ScopedUser) {
    return { data: await this.reminders.list(user.userId) };
  }

  @Get('documents/:documentUuid')
  async listForDocument(
    @Param('documentUuid') documentUuid: string,
    @CurrentUser() user: ScopedUser,
  ) {
    return { data: await this.reminders.listForDocument(user.userId, documentUuid) };
  }

  @Post('documents/:documentUuid')
  async create(
    @Param('documentUuid') documentUuid: string,
    @Body() body: unknown,
    @CurrentUser() user: ScopedUser,
  ) {
    const input = CreateDocumentReminderInputSchema.parse(body);
    return { data: await this.reminders.create(user.userId, documentUuid, input) };
  }

  @Put(':uuid')
  async update(
    @Param('uuid') uuid: string,
    @Body() body: unknown,
    @CurrentUser() user: ScopedUser,
  ) {
    const input = UpdateDocumentReminderInputSchema.parse(body);
    return {
      data: await this.reminders.setCompleted(user.userId, uuid, input.completed),
    };
  }

  @Delete(':uuid')
  async remove(@Param('uuid') uuid: string, @CurrentUser() user: ScopedUser) {
    await this.reminders.remove(user.userId, uuid);
    return { data: null };
  }
}
