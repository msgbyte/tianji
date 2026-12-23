import { logger } from '../../utils/logger.js';
import { prisma } from '../_client.js';
import {
  isAppPrimaryHostname,
  isValidCustomDomain,
  normalizeCustomDomain,
} from './domain.js';

export class CustomDomainManager {
  private customDomainPage: Record<
    string,
    {
      workspaceId: string;
      pageId: string;
      slug: string;
      type: 'status' | 'static';
    }
  > = {}; // key: normalized domain

  constructor(autoLoad = true) {
    if (autoLoad) {
      this.loadCustomDomains();
    }
  }

  async loadCustomDomains() {
    try {
      const [monitorStatusPages, generalPages] = await Promise.all([
        prisma.monitorStatusPage.findMany({
          where: {
            domain: {
              not: null,
            },
          },
          select: {
            id: true,
            domain: true,
            workspaceId: true,
            slug: true,
          },
        }),
        prisma.page.findMany({
          where: {
            domain: {
              not: null,
            },
          },
          select: {
            id: true,
            domain: true,
            workspaceId: true,
            slug: true,
          },
        }),
      ]);

      let loadedStatusPages = 0;
      let loadedGeneralPages = 0;

      monitorStatusPages.forEach((item) => {
        if (!item.domain) {
          return;
        }
        const normalizedDomain = normalizeCustomDomain(item.domain);
        if (
          !normalizedDomain ||
          !isValidCustomDomain(normalizedDomain) ||
          isAppPrimaryHostname(normalizedDomain)
        ) {
          logger.warn(
            `Skipping invalid or reserved custom domain "${item.domain}" for status page ${item.id}`
          );
          return;
        }
        this.customDomainPage[normalizedDomain] = {
          pageId: item.id,
          workspaceId: item.workspaceId,
          slug: item.slug,
          type: 'status',
        };
        loadedStatusPages += 1;
      });
      generalPages.forEach((item) => {
        if (!item.domain) {
          return;
        }
        const normalizedDomain = normalizeCustomDomain(item.domain);
        if (
          !normalizedDomain ||
          !isValidCustomDomain(normalizedDomain) ||
          isAppPrimaryHostname(normalizedDomain)
        ) {
          logger.warn(
            `Skipping invalid or reserved custom domain "${item.domain}" for static page ${item.id}`
          );
          return;
        }
        this.customDomainPage[normalizedDomain] = {
          pageId: item.id,
          workspaceId: item.workspaceId,
          slug: item.slug,
          type: 'static',
        };
        loadedGeneralPages += 1;
      });

      logger.info(
        `Loaded ${loadedStatusPages + loadedGeneralPages} custom domain for pages (${loadedStatusPages} monitor status pages, ${loadedGeneralPages} general pages)`
      );
    } catch (err) {
      logger.error('Cannot load page domain list:', err);
    }
  }

  /**
   * Check whether a custom domain is valid, non-reserved, and not already in use.
   * Returns true if available.
   */
  async checkDomain(domain: string, excludePageId?: string) {
    const normalizedDomain = normalizeCustomDomain(domain);
    if (
      !normalizedDomain ||
      !isValidCustomDomain(normalizedDomain) ||
      isAppPrimaryHostname(normalizedDomain)
    ) {
      return false;
    }

    const domainFilter = [
      {
        domain: {
          equals: normalizedDomain,
          mode: 'insensitive' as const,
        },
      },
      {
        domain: {
          equals: `${normalizedDomain}.`,
          mode: 'insensitive' as const,
        },
      },
    ];

    const [monitorStatusPage, generalPage] = await Promise.all([
      prisma.monitorStatusPage.findFirst({
        where: {
          OR: domainFilter,
          id: {
            notIn: excludePageId ? [excludePageId] : [],
          },
        },
      }),
      prisma.page.findFirst({
        where: {
          OR: domainFilter,
          id: {
            notIn: excludePageId ? [excludePageId] : [],
          },
        },
      }),
    ]);

    return !monitorStatusPage && !generalPage;
  }

  removePageDomain(pageId: string) {
    for (const [key, entry] of Object.entries(this.customDomainPage)) {
      if (entry.pageId === pageId) {
        delete this.customDomainPage[key];
      }
    }
  }

  async updatePageDomain(
    domain: string,
    info: {
      workspaceId: string;
      pageId: string;
      slug: string;
      type?: 'status' | 'static';
    }
  ) {
    this.removePageDomain(info.pageId);

    const normalizedDomain = normalizeCustomDomain(domain);
    if (
      !normalizedDomain ||
      !isValidCustomDomain(normalizedDomain) ||
      isAppPrimaryHostname(normalizedDomain)
    ) {
      logger.warn(
        `Refusing to register invalid or reserved custom domain "${domain}" for page ${info.pageId}`
      );
      return;
    }

    this.customDomainPage[normalizedDomain] = {
      ...info,
      type: info.type ?? 'static',
    };
    logger.info(`Update page domain: ${normalizedDomain} to page ${info.pageId}`);
  }

  findPageDomain(domain: string) {
    const normalizedDomain = normalizeCustomDomain(domain);
    if (
      !normalizedDomain ||
      !isValidCustomDomain(normalizedDomain) ||
      isAppPrimaryHostname(normalizedDomain)
    ) {
      return null;
    }

    if (!this.customDomainPage[normalizedDomain]) {
      return null;
    }

    return this.customDomainPage[normalizedDomain];
  }
}

export const customDomainManager = new CustomDomainManager();
