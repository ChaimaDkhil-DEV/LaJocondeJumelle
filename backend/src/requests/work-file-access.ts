import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { Request, File as StoredFile } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/auth.types';
import type { RequestFileAccess } from '../files/file-access';
import { FilesService } from '../files/files.service';
import { canReadRequestAudio, canWriteInThread } from './domain/access-policy';
import { RequestPolicyLoader, toPolicyCategory, toPolicyRequest } from './request-policy.loader';

/**
 * Fichiers des demandes de travail : mêmes droits que la demande parente (R8). Demande diffusée (022, D5) :
 * vocal, pièces jointes et photos en vue complète seulement, jamais sur un simple résumé.
 */
@Injectable()
export class WorkFileAccess implements RequestFileAccess, OnModuleInit {
  constructor(
    private readonly files: FilesService,
    private readonly policies: RequestPolicyLoader,
  ) {}

  onModuleInit(): void {
    this.files.registerAccess('WORK', this);
  }

  async canRead(user: AuthenticatedUser, _file: StoredFile, request: Request): Promise<boolean> {
    const category = await this.policies.category(request.categoryId);
    return category !== null && canReadRequestAudio(user, toPolicyRequest(request), toPolicyCategory(category));
  }

  async canAttach(user: AuthenticatedUser, request: Request): Promise<boolean> {
    const category = await this.policies.category(request.categoryId);
    return category !== null && canWriteInThread(user, toPolicyRequest(request), toPolicyCategory(category));
  }
}
