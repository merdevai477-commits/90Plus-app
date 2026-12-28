/**
 * App Version Control Routes
 * للتحكم في إصدارات التطبيق وإجبار التحديث
 */

import { Router, Request, Response } from 'express';
import { getAppFeatures } from '../services/app-features.service';
import { isAdsFeatureEnabled, setAdsEnabledOverride } from '../services/ads-feature-flag';
import { requireAuth } from '../middleware/clerk.middleware';
import { requireAdmin } from '../middleware/admin.middleware';
import { logger } from '../utils/logger';
import { ErrorCode, sendError } from '../constants/errors';
import { getAppUpdateNotice } from '../services/app-update-notice.service';
import { checkBroadcastChannels } from '../services/broadcast-channels.service';

const router = Router();

// Current app version configuration
// يمكن تحديثها من خلال admin endpoint
let appVersionConfig = {
    currentVersion: process.env.APP_CURRENT_VERSION || '1.1.1',
    minimumVersion: process.env.APP_MINIMUM_VERSION || '1.0.0',
    forceUpdate: process.env.APP_FORCE_UPDATE === 'true',
    maintenanceMode: process.env.APP_MAINTENANCE_MODE === 'true',
    maintenanceMessage: process.env.APP_MAINTENANCE_MESSAGE || 'التطبيق تحت الصيانة. يرجى المحاولة لاحقاً.',
    updateMessage: process.env.APP_UPDATE_MESSAGE || 'يجب تحديث التطبيق لاستمرار الاستخدام.',
    updateUrl: {
        // Must match app.json package + eas.json ascAppId (see front/constants/shareLinks.ts).
        android: process.env.APP_UPDATE_URL_ANDROID || 'https://play.google.com/store/apps/details?id=com.mhmdsh1892.ninetyplusapp',
        ios: process.env.APP_UPDATE_URL_IOS || 'https://apps.apple.com/app/90plus/id6758296989',
    },
};

/**
 * GET /api/app/version
 * Check app version and get update requirements
 * Public endpoint - no auth required
 */
router.get('/version', async (req: Request, res: Response): Promise<void> => {
    try {
        const clientVersion = req.query.version as string || req.headers['x-app-version'] as string;
        const platform = (req.query.platform as string || req.headers['x-platform'] as string || 'android').toLowerCase();

        // If maintenance mode is enabled, block all requests
        if (appVersionConfig.maintenanceMode) {
            res.status(503).json({
                status: 'MAINTENANCE',
                message: appVersionConfig.maintenanceMessage,
                maintenance: true,
                maintenanceMessage: appVersionConfig.maintenanceMessage,
            });
            return;
        }

        // Soft: behind latest marketing version. Force: below minimum (or admin force flag).
        const belowMinimum =
            !!clientVersion && compareVersions(clientVersion, appVersionConfig.minimumVersion) < 0;
        const updateAvailable =
            !!clientVersion && compareVersions(clientVersion, appVersionConfig.currentVersion) < 0;
        const forceUpdateRequired =
            belowMinimum || (updateAvailable && appVersionConfig.forceUpdate);
        const needsUpdate = updateAvailable || belowMinimum;

        const softMessage =
            process.env.APP_SOFT_UPDATE_MESSAGE ||
            'يتوفر إصدار جديد من التطبيق. حدّث الآن لأفضل تجربة.';

        res.json({
            status: 'SUCCESS',
            data: {
                currentVersion: appVersionConfig.currentVersion,
                minimumVersion: appVersionConfig.minimumVersion,
                clientVersion: clientVersion || 'unknown',
                needsUpdate,
                updateAvailable,
                forceUpdate: forceUpdateRequired,
                updateMessage: forceUpdateRequired
                    ? appVersionConfig.updateMessage
                    : updateAvailable
                      ? softMessage
                      : null,
                updateUrl: appVersionConfig.updateUrl[platform as 'android' | 'ios'] || appVersionConfig.updateUrl.android,
                maintenance: false,
            },
        });
    } catch (error: any) {
        logger.error('App version check error:', error);
        sendError(req, res, ErrorCode.INTERNAL, 'Internal server error');
    }
});

/**
 * GET /api/app/status
 * Get app status (maintenance mode, etc.)
 * Public endpoint
 */
router.get('/status', async (req: Request, res: Response): Promise<void> => {
    try {
        res.json({
            status: 'SUCCESS',
            data: {
                maintenance: appVersionConfig.maintenanceMode,
                maintenanceMessage: appVersionConfig.maintenanceMessage,
                currentVersion: appVersionConfig.currentVersion,
                minimumVersion: appVersionConfig.minimumVersion,
            },
        });
    } catch (error: any) {
        logger.error('App status check error:', error);
        sendError(req, res, ErrorCode.INTERNAL, 'Internal server error');
    }
});

/**
 * GET /api/app/features
 * Public feature flags (World Cup tab unlock, etc.)
 */
router.get('/update-notice', async (_req: Request, res: Response): Promise<void> => {
    const notice = await getAppUpdateNotice();
    res.set('Cache-Control', 'no-store');
    res.json({ status: 'SUCCESS', data: notice });
});

/**
 * GET /api/app/broadcast-channels/check
 * Public endpoint: checks whether one or more broadcast channel names have configured links.
 * Query: ?name=beIN+SPORTS+1 or ?names=beIN+SPORTS+1||ON+Time+Sports+1 (or repeated ?name=...)
 */
router.get('/broadcast-channels/check', async (req: Request, res: Response): Promise<void> => {
    try {
        const names: string[] = [];
        const rawName = req.query.name;
        if (typeof rawName === 'string' && rawName.trim()) {
            names.push(rawName.trim());
        } else if (Array.isArray(rawName)) {
            for (const entry of rawName) {
                if (typeof entry === 'string' && entry.trim()) names.push(entry.trim());
            }
        }
        const rawNames = req.query.names;
        if (typeof rawNames === 'string' && rawNames.trim()) {
            for (const part of rawNames.split('||')) {
                const cleaned = part.trim();
                if (cleaned) names.push(cleaned);
            }
        } else if (Array.isArray(rawNames)) {
            for (const entry of rawNames) {
                if (typeof entry === 'string') {
                    for (const part of entry.split('||')) {
                        const cleaned = part.trim();
                        if (cleaned) names.push(cleaned);
                    }
                }
            }
        }

        const unique = Array.from(new Set(names)).slice(0, 20);
        const channels = await checkBroadcastChannels(unique);
        res.set('Cache-Control', 'public, max-age=15, stale-while-revalidate=30');
        res.json({
            status: 'SUCCESS',
            data: { channels },
        });
    } catch (error: any) {
        logger.error('Broadcast channel check error:', error);
        sendError(req, res, ErrorCode.INTERNAL, 'Internal server error');
    }
});

router.get('/features', (_req: Request, res: Response): void => {
    res.json({
        status: 'SUCCESS',
        features: getAppFeatures(),
    });
});

/**
 * POST /api/app/admin/ads
 * Turn ads on or off without shipping a new app build.
 * Body: { "enabled": true | false }
 * A restart follows ADS_ENABLED again unless that env var is set.
 */
router.post('/admin/ads', requireAdmin, (req: Request, res: Response): void => {
    const enabled = req.body?.enabled === true || req.body?.enabled === 'true';
    setAdsEnabledOverride(enabled);
    logger.info('Ads feature flag updated', { enabled });
    res.json({
        status: 'SUCCESS',
        data: { enabled: isAdsFeatureEnabled() },
    });
});

/**
 * POST /api/app/admin/version
 * Update app version configuration (Admin only)
 */
router.post('/admin/version', requireAdmin, async (req: Request, res: Response): Promise<void> => {
    try {
        const {
            currentVersion,
            minimumVersion,
            forceUpdate,
            maintenanceMode,
            maintenanceMessage,
            updateMessage,
            updateUrl,
        } = req.body;

        // Update configuration
        if (currentVersion !== undefined) appVersionConfig.currentVersion = currentVersion;
        if (minimumVersion !== undefined) appVersionConfig.minimumVersion = minimumVersion;
        if (forceUpdate !== undefined) appVersionConfig.forceUpdate = forceUpdate === true || forceUpdate === 'true';
        if (maintenanceMode !== undefined) appVersionConfig.maintenanceMode = maintenanceMode === true || maintenanceMode === 'true';
        if (maintenanceMessage !== undefined) appVersionConfig.maintenanceMessage = maintenanceMessage;
        if (updateMessage !== undefined) appVersionConfig.updateMessage = updateMessage;
        if (updateUrl) {
            if (updateUrl.android) appVersionConfig.updateUrl.android = updateUrl.android;
            if (updateUrl.ios) appVersionConfig.updateUrl.ios = updateUrl.ios;
        }

        logger.info('App version config updated:', appVersionConfig);

        res.json({
            status: 'SUCCESS',
            message: 'تم تحديث إعدادات الإصدار بنجاح',
            data: appVersionConfig,
        });
    } catch (error: any) {
        logger.error('Update app version config error:', error);
        sendError(req, res, ErrorCode.INTERNAL, 'Internal server error');
    }
});

/**
 * GET /api/app/admin/version
 * Get current app version configuration (Admin only)
 */
router.get('/admin/version', requireAdmin, async (req: Request, res: Response): Promise<void> => {
    try {
        res.json({
            status: 'SUCCESS',
            data: appVersionConfig,
        });
    } catch (error: any) {
        logger.error('Get app version config error:', error);
        sendError(req, res, ErrorCode.INTERNAL, 'Internal server error');
    }
});

/**
 * Helper function to compare semantic versions
 * Returns: -1 if v1 < v2, 0 if v1 === v2, 1 if v1 > v2
 */
function compareVersions(v1: string, v2: string): number {
    const parts1 = v1.split('.').map(Number);
    const parts2 = v2.split('.').map(Number);
    const maxLength = Math.max(parts1.length, parts2.length);

    for (let i = 0; i < maxLength; i++) {
        const part1 = parts1[i] || 0;
        const part2 = parts2[i] || 0;

        if (part1 < part2) return -1;
        if (part1 > part2) return 1;
    }

    return 0;
}

export default router;


/**
 * GET /api/app/check-update
 * Check if app update is available (alias for /version with simpler response)
 * Public endpoint
 */
router.get('/check-update', async (req: Request, res: Response): Promise<void> => {
    try {
        const currentVersion = req.query.currentVersion as string || req.query.version as string;
        const platform = (req.query.platform as string || 'android').toLowerCase();
        
        if (!currentVersion) {
            sendError(req, res, ErrorCode.VALIDATION, 'currentVersion is required');
            return;
        }
        
        // Check if maintenance mode
        if (appVersionConfig.maintenanceMode) {
            res.json({
                status: 'SUCCESS',
                data: {
                    updateAvailable: false,
                    currentVersion,
                    maintenance: true,
                    message: appVersionConfig.maintenanceMessage
                }
            });
            return;
        }
        
        // Compare versions
        const updateAvailable = compareVersions(currentVersion, appVersionConfig.currentVersion) < 0;
        const forceUpdate = compareVersions(currentVersion, appVersionConfig.minimumVersion) < 0;
        
        res.json({
            status: 'SUCCESS',
            data: {
                updateAvailable,
                currentVersion,
                latestVersion: appVersionConfig.currentVersion,
                minimumVersion: appVersionConfig.minimumVersion,
                forceUpdate,
                message: updateAvailable ? appVersionConfig.updateMessage : 'No updates available',
                downloadUrl: appVersionConfig.updateUrl[platform as 'android' | 'ios'] || appVersionConfig.updateUrl.android
            }
        });
    } catch (error: any) {
        logger.error('Check update error:', error);
        sendError(req, res, ErrorCode.INTERNAL, 'Internal server error');
    }
});
