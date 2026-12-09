import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AppConfig } from '../config/config';
import { APP_CONFIG } from '../config/config.module';
import { AllowPendingPasswordChange } from './allow-pending-password-change.decorator';
import { ChangePasswordDto, LoginDto } from './auth.dto';
import { AuthService } from './auth.service';
import { toMeResponse, type AuthContext, type AuthenticatedUser, type MeResponse } from './auth.types';
import { CaptchaAction, CaptchaGuard } from './captcha.guard';
import { CurrentAuth, CurrentUser } from './current-user.decorator';
import { LoginThrottlerGuard } from './login-throttler.guard';
import { Public } from './public.decorator';
import { groupFlagsOf, isVoiceRequestMember } from '../common/group-flags';
import { isAdministrationMember, voiceHomeAudience } from '../common/voice-home';
import { PrismaService } from '../common/prisma.service';
import { clientIp } from '../common/request-info';
import { SESSION_COOKIE } from './session.guard';
import { SessionService } from './session.service';
import { TurnstileService } from './turnstile.service';
import { ParentAllowed } from './parent-allowed.decorator';
import { PasswordChangeRateLimitGuard } from '../common/upload-rate-limit.guard';

@ParentAllowed()
@Controller('auth')
@AllowPendingPasswordChange()
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly prisma: PrismaService,
    private readonly turnstile: TurnstileService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private cookieOptions() {
    return {
      httpOnly: true,
      secure: this.config.cookieSecure,
      sameSite: 'strict' as const,
      path: '/',
    };
  }

  /** Clé publique du CAPTCHA, lue par la page de connexion ; null : CAPTCHA désactivé. */
  @Public()
  @Get('captcha')
  captcha(): { siteKey: string | null } {
    return { siteKey: this.turnstile.siteKey };
  }

  @Public()
  @CaptchaAction('login')
  @UseGuards(LoginThrottlerGuard, CaptchaGuard)
  @Post('login')
  @HttpCode(200)
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ user: MeResponse }> {
    const { token, user } = await this.auth.login(dto.username, dto.password, clientIp(req));
    res.cookie(SESSION_COOKIE, token, { ...this.cookieOptions(), maxAge: await this.sessions.cookieMaxAgeMs() });
    return { user: await this.profile(user) };
  }

  @Post('logout')
  @HttpCode(204)
  async logout(
    @CurrentAuth() auth: AuthContext,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.logout(auth.user, auth.sessionId, clientIp(req));
    res.clearCookie(SESSION_COOKIE, this.cookieOptions());
  }

  @Get('me')
  async me(@CurrentUser() user: AuthenticatedUser): Promise<MeResponse> {
    return this.profile(user);
  }

  /**
   * Profil de la session : groupes à clé système, appartenance à une catégorie diffusée et à la catégorie
   * Administration (boutons de l'accueil vocal, R20) : trois lectures.
   */
  private async profile(user: AuthenticatedUser): Promise<MeResponse> {
    const [flags, voiceRequestMember, administrationMember] = await Promise.all([
      groupFlagsOf(this.prisma, user.id),
      isVoiceRequestMember(this.prisma, user.id),
      isAdministrationMember(this.prisma, user.id),
    ]);
    const buttons = user.active ? voiceHomeAudience({ role: user.role, ...flags, administrationMember }) : [];
    return toMeResponse(user, flags, voiceRequestMember, buttons);
  }

  @Post('password')
  @UseGuards(PasswordChangeRateLimitGuard)
  @HttpCode(204)
  async changePassword(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: ChangePasswordDto,
    @Req() req: Request,
  ): Promise<void> {
    await this.auth.changePassword(auth.user, auth.sessionId, dto.currentPassword, dto.newPassword, clientIp(req));
  }
}
