import { Controller, Get, Param } from '@nestjs/common';
import type { Availability, Circuit, HomeButton, RequestKind, RoutingMode } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { CategoriesService } from './categories.service';

export interface CategoryOption {
  id: string;
  name: string;
  circuit: Circuit;
  routingMode: RoutingMode;
  photoRequired: boolean;
  /** WORK : demande de travail ; COVERAGE : garde, à créer dans « Nouvelle affectation ». */
  kind: RequestKind;
}

export interface RecipientOption {
  id: string;
  displayName: string;
  jobTitle: string | null;
  /** Disponibilité déclarée : « absent » est signalé au demandeur, sans bloquer l'envoi. */
  availability: Availability;
}

/** Un des trois boutons de l'accueil enseignant (022, D3). */
export interface HomeButtonOption {
  button: HomeButton;
  /** Catégorie reliée au bouton, ou null si l'administration n'en a pas relié. */
  categoryId: string | null;
  /** Catégorie active, diffusée, avec au moins un membre actif autre que l'appelant. */
  available: boolean;
}

/** Page « Groupes et profils » d'une catégorie de l'accueil vocal (023, D2) : jamais l'appelant, ni un parent. */
export interface HomeDirectory {
  categoryId: string;
  /** Groupes actifs, dans l'ordre de création ; membres limités aux profils ci-dessous. */
  groups: Array<{ id: string; name: string; memberIds: string[] }>;
  profiles: Array<{ id: string; displayName: string; jobTitle: string | null }>;
}

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  /** Catégories actives dans lesquelles l'utilisateur peut créer une demande. */
  @Get()
  list(@CurrentUser() user: AuthenticatedUser): Promise<CategoryOption[]> {
    return this.categories.creatableCategories(user);
  }

  /** Boutons de l'accueil enseignant, toujours dans l'ordre Administration, Surveillance, Femme de ménage (022, D3). */
  @Get('home-buttons')
  homeButtons(@CurrentUser() user: AuthenticatedUser): Promise<HomeButtonOption[]> {
    return this.categories.homeButtons(user);
  }

  /** Groupes et profils d'une catégorie de l'accueil vocal (023, D2) ; 404 hors des boutons de l'appelant. */
  @Get('home-buttons/:button/directory')
  homeDirectory(@CurrentUser() user: AuthenticatedUser, @Param('button') button: string): Promise<HomeDirectory> {
    return this.categories.homeDirectory(user, button);
  }

  /** Destinataires possibles (circuit A) ; vide en circuit B (le demandeur ne choisit pas l'agent). */
  @Get(':id/recipients')
  recipients(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string): Promise<RecipientOption[]> {
    return this.categories.recipients(user, id);
  }
}
