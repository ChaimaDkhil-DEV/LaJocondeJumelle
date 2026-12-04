import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { clientIp, requestPath } from '../common/request-info';
import type { RequestContext } from '../requests/requests.service';
import {
  CancelDto,
  CancelSeriesDto,
  CreateSeriesDto,
  CreateSessionDto,
  DuplicateSessionDto,
  ExportQuery,
  MineQuery,
  RetractSessionsDto,
  SeriesQuery,
  SessionsQuery,
  UpdateSeriesDto,
  UpdateSessionDto,
} from './timetable.dto';
import { TimetableExportService } from './timetable-export.service';
import { TimetableService } from './timetable.service';

function contextOf(req: Request): RequestContext {
  return { ip: clientIp(req), route: requestPath(req), method: req.method };
}

/**
 * Emplois du temps (020) — contracts/api.md. Les droits sont revérifiés par le service (AttendanceGate) ;
 * l'identité vient de la session, l'heure du serveur.
 */
@Controller('timetable')
export class TimetableController {
  constructor(
    private readonly timetable: TimetableService,
    private readonly exporter: TimetableExportService,
  ) {}

  /** Enseignant : son propre emploi du temps (14 jours au plus) ; aucun autre enseignant ne peut être demandé. */
  @Get('mine')
  mine(@CurrentUser() user: AuthenticatedUser, @Query() query: MineQuery, @Req() req: Request) {
    return this.timetable.mine(user, query, contextOf(req));
  }

  /**
   * Administration : export PDF ou Word (une page par enseignant ou par classe). Les en-têtes de téléchargement sont
   * posés après la production du fichier : une erreur garde la réponse JSON habituelle.
   */
  @Get('export')
  async exportTimetable(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ExportQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const file = await this.exporter.export(user, query, contextOf(req));
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    return new StreamableFile(file.buffer);
  }

  /** Administration : séances d'une période (31 jours au plus). */
  @Get('sessions')
  sessions(@CurrentUser() user: AuthenticatedUser, @Query() query: SessionsQuery, @Req() req: Request) {
    return this.timetable.listSessions(user, query, contextOf(req));
  }

  /** Administration : séance isolée. */
  @Post('sessions')
  createSession(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateSessionDto, @Req() req: Request) {
    return this.timetable.createSession(user, dto, contextOf(req));
  }

  /** Administration : modification d'une séance seule (détachée de sa série). */
  @Patch('sessions/:id')
  updateSession(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: UpdateSessionDto, @Req() req: Request) {
    return this.timetable.updateSession(user, id, dto, contextOf(req));
  }

  /** Administration : duplication vers d'autres jours, en une transaction ; `dryRun` pour l'aperçu (200, rien d'écrit). */
  @Post('sessions/:id/duplicate')
  async duplicateSession(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: DuplicateSessionDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.timetable.duplicateSession(user, id, dto, contextOf(req));
    res.status(dto.dryRun ? 200 : 201);
    return result;
  }

  /** Administration : retrait de séances créées par la grille (« Annuler ») ; les lignes restent. */
  @Post('sessions/retract')
  @HttpCode(200)
  retractSessions(@CurrentUser() user: AuthenticatedUser, @Body() dto: RetractSessionsDto, @Req() req: Request) {
    return this.timetable.retractSessions(user, dto.ids, contextOf(req));
  }

  /** Administration : une séance annulée ou retirée redevient prévue (« Annuler » / « Rétablir » de la grille). */
  @Post('sessions/:id/restore')
  @HttpCode(200)
  restoreSession(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Req() req: Request) {
    return this.timetable.restoreSession(user, id, contextOf(req));
  }

  /** Administration : annulation d'une séance, motif obligatoire. */
  @Post('sessions/:id/cancel')
  @HttpCode(200)
  cancelSession(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: CancelDto, @Req() req: Request) {
    return this.timetable.cancelSession(user, id, dto, contextOf(req));
  }

  /** Administration : séries hebdomadaires. */
  @Get('series')
  series(@CurrentUser() user: AuthenticatedUser, @Query() query: SeriesQuery, @Req() req: Request) {
    return this.timetable.listSeries(user, query, contextOf(req));
  }

  /** Administration : série hebdomadaire et ses séances, tout ou rien. */
  @Post('series')
  createSeries(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateSeriesDto, @Req() req: Request) {
    return this.timetable.createSeries(user, dto, contextOf(req));
  }

  /** Administration : changement d'une série à partir d'une date. */
  @Patch('series/:id')
  updateSeries(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: UpdateSeriesDto, @Req() req: Request) {
    return this.timetable.updateSeries(user, id, dto, contextOf(req));
  }

  /** Administration : annulation des séances d'une série entre deux dates. */
  @Post('series/:id/cancel')
  @HttpCode(200)
  cancelSeries(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: CancelSeriesDto, @Req() req: Request) {
    return this.timetable.cancelSeriesRange(user, id, dto, contextOf(req));
  }
}
