/**
 * Player Cache Service
 * 
 * Caches player, team, and H2H data in PostgreSQL to reduce API calls.
 * Similar to MatchCacheService but for player/team data.
 */

import { CachedPlayer, CachedTeam, CachedH2H } from '@prisma/client';
import { logger } from '../utils/logger';
import prisma from '../lib/prisma'; // ✅ Use centralized singleton

// Cache TTL for in-memory cache
// Players refresh often during tournaments (goals/assists after each match).
const MEMORY_CACHE_TTL = 15 * 60 * 1000; // 15 minutes for players
const PLAYER_DB_MAX_AGE_MS = 15 * 60 * 1000; // DB fallback must be fresh or we re-hit API
const TEAM_MEMORY_CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours for teams (optimization)
// Lineup reads run every few seconds per live match; one roster write per fixture per window is enough for search.
const LINEUP_PLAYERS_WRITE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const LINEUP_PLAYERS_WRITTEN_MAX = 2_000;

export interface GetPlayerCacheOptions {
    forceRefresh?: boolean;
}

interface CacheEntry<T> {
    data: T;
    timestamp: number;
}

interface PlayerFromAPI {
    player: {
        id: number;
        name: string;
        firstname: string | null;
        lastname: string | null;
        age: number | null;
        birth: {
            date: string | null;
            place: string | null;
            country: string | null;
        };
        nationality: string | null;
        height: string | null;
        weight: string | null;
        injured: boolean;
        photo: string | null;
    };
    statistics: Array<{
        team: {
            id: number;
            name: string;
            logo: string;
        };
        league: {
            id: number;
            name: string;
            country: string;
            logo: string;
            flag: string | null;
            season: number;
        };
        games: {
            appearences: number | null;
            lineups: number | null;
            minutes: number | null;
            number: number | null;
            position: string | null;
            rating: string | null;
            captain: boolean;
        };
        goals: {
            total: number | null;
            conceded: number | null;
            assists: number | null;
            saves: number | null;
        };
        cards: {
            yellow: number | null;
            yellowred: number | null;
            red: number | null;
        };
    }>;
}

interface TeamFromAPI {
    team: {
        id: number;
        name: string;
        code: string | null;
        country: string | null;
        founded: number | null;
        national: boolean;
        logo: string | null;
    };
    venue: {
        id: number | null;
        name: string | null;
        address: string | null;
        city: string | null;
        capacity: number | null;
        surface: string | null;
        image: string | null;
    };
}

import { redisCacheService } from './redis-cache.service';

class PlayerCacheService {
    // In-memory cache for fast access (fallback)
    private playerCache = new Map<number, CacheEntry<any>>();
    private teamCache = new Map<number, CacheEntry<any>>();
    private h2hCache = new Map<string, CacheEntry<any>>();
    private lineupPlayersWrittenAt = new Map<string, number>();
    private readonly MAX_CACHE_ENTRIES = 1000;

    // ✅ Request deduplication: prevent multiple simultaneous API calls for the same player/team
    private pendingPlayerRequests = new Map<number, Promise<PlayerFromAPI | null>>();
    private pendingTeamRequests = new Map<number, Promise<TeamFromAPI | null>>();

    private setBoundedCache<K, V>(map: Map<K, V>, key: K, value: V): void {
        if (!map.has(key) && map.size >= this.MAX_CACHE_ENTRIES) {
            const oldest = map.keys().next().value;
            if (oldest !== undefined) map.delete(oldest);
        }
        map.set(key, value);
    }

    getInProcessCacheSizes(): { players: number; teams: number; h2h: number } {
        return {
            players: this.playerCache.size,
            teams: this.teamCache.size,
            h2h: this.h2hCache.size,
        };
    }

    /**
     * Get H2H cache key
     */
    private getH2HKey(team1Id: number, team2Id: number): string {
        // Always use smaller ID first for consistency
        const [id1, id2] = team1Id < team2Id ? [team1Id, team2Id] : [team2Id, team1Id];
        return `${id1}_${id2}`;
    }

    /**
     * Get player from cache or API
     * ✅ Request deduplication: If 1000 users request the same player, only 1 API call is made
     * ✅ All users share the same cached data from database
     */
    async getPlayer(
        playerId: number,
        fetchFromApi: () => Promise<PlayerFromAPI[]>,
        options?: GetPlayerCacheOptions,
    ): Promise<PlayerFromAPI | null> {
        const redisKey = `player:${playerId}`;
        const forceRefresh = options?.forceRefresh === true;

        if (!forceRefresh) {
            // 1. Check Redis cache first, then memory cache
            const redisCached = await redisCacheService.get<CacheEntry<any>>(redisKey);
            if (redisCached && Date.now() - redisCached.timestamp < MEMORY_CACHE_TTL) {
                logger.debug(`📦 Player ${playerId} from Redis cache (shared for all users)`);
                this.setBoundedCache(this.playerCache, playerId, redisCached);
                return redisCached.data;
            }

            const memoryCached = this.playerCache.get(playerId);
            if (memoryCached && Date.now() - memoryCached.timestamp < MEMORY_CACHE_TTL) {
                logger.debug(`📦 Player ${playerId} from memory cache (shared for all users)`);
                return memoryCached.data;
            }

            // 2. DB fallback only when recently updated — stale rows used to freeze goals at 0
            const dbPlayer = await prisma.cachedPlayer.findUnique({
                where: { playerId },
            });

            if (dbPlayer?.fullData) {
                const dbAge = Date.now() - dbPlayer.updatedAt.getTime();
                if (dbAge < PLAYER_DB_MAX_AGE_MS) {
                    const playerData = dbPlayer.fullData as unknown as PlayerFromAPI;
                    const cacheEntry: CacheEntry<any> = { data: playerData, timestamp: Date.now() };
                    await redisCacheService.set(redisKey, cacheEntry, MEMORY_CACHE_TTL);
                    this.setBoundedCache(this.playerCache, playerId, cacheEntry);
                    logger.debug(`📦 Player ${playerId} from database (${Math.round(dbAge / 1000)}s old)`);
                    return playerData;
                }
                logger.debug(`📦 Player ${playerId} DB cache stale (${Math.round(dbAge / 60000)}m) — refreshing from API`);
            }
        } else {
            this.playerCache.delete(playerId);
            await redisCacheService.del(redisKey).catch(() => undefined);
        }

        // ✅ 3. Request deduplication: Check if there's already a pending request for this player
        const pendingRequest = this.pendingPlayerRequests.get(playerId);
        if (pendingRequest) {
            logger.debug(`⏳ Waiting for pending player request ${playerId} (${this.pendingPlayerRequests.size} concurrent requests)`);
            return await pendingRequest;
        }

        // ✅ 4. Create new API request and share it with all concurrent requests
        logger.debug(`📡 Fetching player ${playerId} from API (this request will be shared with all concurrent users)`);
        const apiRequestPromise = (async () => {
            try {
                const apiData = await fetchFromApi();
                if (apiData && apiData.length > 0) {
                    const player = apiData[0];

                    // Cache in database (shared for all users)
                    await this.cachePlayer(player);

                    // Cache in Redis and memory
                    const cacheEntry: CacheEntry<any> = { data: player, timestamp: Date.now() };
                    await redisCacheService.set(redisKey, cacheEntry, MEMORY_CACHE_TTL);
                    this.setBoundedCache(this.playerCache, playerId, cacheEntry);

                    logger.debug(`✅ Player ${playerId} cached (shared for all users)`);
                    return player;
                }
                return null;
            } catch (error) {
                logger.error(`Failed to fetch player ${playerId}:`, error);
                return null;
            } finally {
                // Remove from pending requests after completion
                this.pendingPlayerRequests.delete(playerId);
            }
        })();

        // Store the promise so other concurrent requests can wait for it
        this.pendingPlayerRequests.set(playerId, apiRequestPromise);

        // Wait for the API request to complete
        return await apiRequestPromise;
    }

    /**
     * Cache player in database
     * ✅ Uses most recent season statistics for current team info
     */
    async cachePlayer(player: PlayerFromAPI): Promise<void> {
        // ✅ Get current season
        const now = new Date();
        const currentYear = now.getFullYear();
        const currentMonth = now.getMonth();
        const currentSeason = currentMonth >= 6 ? currentYear : currentYear - 1;
        
        // ✅ Find statistics from current season, or most recent season
        let stats = player.statistics.find(s => s.league?.season === currentSeason);
        if (!stats && player.statistics.length > 0) {
            // Sort by season descending and take the most recent
            const sortedStats = [...player.statistics].sort((a, b) => {
                const seasonA = a.league?.season || 0;
                const seasonB = b.league?.season || 0;
                return seasonB - seasonA;
            });
            stats = sortedStats[0];
        }
        
        // Fallback to first statistics if none found
        if (!stats && player.statistics.length > 0) {
            stats = player.statistics[0];
        }

        try {
            await prisma.cachedPlayer.upsert({
                where: { playerId: player.player.id },
                update: {
                    name: player.player.name,
                    firstname: player.player.firstname,
                    lastname: player.player.lastname,
                    photo: player.player.photo,
                    nationality: player.player.nationality,
                    age: player.player.age,
                    birthDate: player.player.birth?.date,
                    birthPlace: player.player.birth?.place,
                    birthCountry: player.player.birth?.country,
                    height: player.player.height,
                    weight: player.player.weight,
                    teamId: stats?.team?.id,
                    teamName: stats?.team?.name,
                    teamLogo: stats?.team?.logo,
                    position: stats?.games?.position,
                    seasonStats: stats as any,
                    fullData: player as any,
                    updatedAt: new Date(),
                },
                create: {
                    playerId: player.player.id,
                    name: player.player.name,
                    firstname: player.player.firstname,
                    lastname: player.player.lastname,
                    photo: player.player.photo,
                    nationality: player.player.nationality,
                    age: player.player.age,
                    birthDate: player.player.birth?.date,
                    birthPlace: player.player.birth?.place,
                    birthCountry: player.player.birth?.country,
                    height: player.player.height,
                    weight: player.player.weight,
                    teamId: stats?.team?.id,
                    teamName: stats?.team?.name,
                    teamLogo: stats?.team?.logo,
                    position: stats?.games?.position,
                    seasonStats: stats as any,
                    fullData: player as any,
                },
            });

            logger.debug(`✅ Cached player ${player.player.id}: ${player.player.name}`);
        } catch (error) {
            logger.error(`Failed to cache player ${player.player.id}:`, error);
        }
    }

    /** Persist 365 lineup athletes for DB-backed search (no live 365 player listing). */
    async upsertScores365LineupPlayers(
        players: Array<{
            athleteId: number;
            name: string;
            photo?: string | null;
            position?: string | null;
            teamId?: number;
            teamName?: string;
            teamLogo?: string | null;
            fixtureId: number;
        }>,
    ): Promise<void> {
        const now = Date.now();
        const rosterKey = `${players[0]?.fixtureId ?? 0}:${players.length}`;
        const writtenAt = this.lineupPlayersWrittenAt.get(rosterKey);
        if (writtenAt != null && now - writtenAt < LINEUP_PLAYERS_WRITE_INTERVAL_MS) return;
        if (this.lineupPlayersWrittenAt.size >= LINEUP_PLAYERS_WRITTEN_MAX) {
            const oldest = this.lineupPlayersWrittenAt.keys().next().value;
            if (oldest !== undefined) this.lineupPlayersWrittenAt.delete(oldest);
        }
        this.lineupPlayersWrittenAt.set(rosterKey, now);

        for (const p of players) {
            if (!p.athleteId || !p.name?.trim()) continue;
            const fullData = {
                source: '365scores',
                lastFixtureId: p.fixtureId,
                athleteId: p.athleteId,
                name: p.name,
                photo: p.photo ?? null,
                teamId: p.teamId ?? null,
                teamName: p.teamName ?? null,
            };
            try {
                await prisma.cachedPlayer.upsert({
                    where: { playerId: p.athleteId },
                    update: {
                        name: p.name,
                        photo: p.photo ?? undefined,
                        teamId: p.teamId,
                        teamName: p.teamName,
                        teamLogo: p.teamLogo ?? undefined,
                        position: p.position ?? undefined,
                        fullData,
                        updatedAt: new Date(),
                    },
                    create: {
                        playerId: p.athleteId,
                        name: p.name,
                        photo: p.photo ?? null,
                        teamId: p.teamId,
                        teamName: p.teamName,
                        teamLogo: p.teamLogo ?? null,
                        position: p.position ?? null,
                        fullData,
                    },
                });
            } catch (error) {
                logger.debug(`Failed to cache 365 lineup player ${p.athleteId}:`, (error as Error)?.message);
            }
        }
    }

    /**
     * Get team from cache or API
     */
    async getTeam(
        teamId: number,
        fetchFromApi: () => Promise<TeamFromAPI[]>
    ): Promise<TeamFromAPI | null> {
        // 1. Check Redis cache first, then memory cache
        const redisKey = `team:${teamId}`;
        const redisCached = await redisCacheService.get<CacheEntry<any>>(redisKey);
        if (redisCached && Date.now() - redisCached.timestamp < TEAM_MEMORY_CACHE_TTL) {
            logger.debug(`📦 Team ${teamId} from Redis cache (shared for all users)`);
            // Update memory cache
            this.setBoundedCache(this.teamCache, teamId, redisCached);
            return redisCached.data;
        }

        // Check memory cache
        const memoryCached = this.teamCache.get(teamId);
        if (memoryCached && Date.now() - memoryCached.timestamp < TEAM_MEMORY_CACHE_TTL) {
            logger.debug(`📦 Team ${teamId} from memory cache (shared for all users)`);
            return memoryCached.data;
        }

        // 2. Check database (shared for all users)
        const dbTeam = await prisma.cachedTeam.findUnique({
            where: { teamId },
        });

        if (dbTeam) {
            const teamData = dbTeam.fullData as unknown as TeamFromAPI;
            const cacheEntry: CacheEntry<any> = { data: teamData, timestamp: Date.now() };
            
            // Update Redis cache
            await redisCacheService.set(redisKey, cacheEntry, TEAM_MEMORY_CACHE_TTL);
            
            // Update memory cache
            this.setBoundedCache(this.teamCache, teamId, cacheEntry);
            logger.debug(`📦 Team ${teamId} from database (shared for all users)`);
            return teamData;
        }

        // ✅ 3. Request deduplication: Check if there's already a pending request for this team
        const pendingRequest = this.pendingTeamRequests.get(teamId);
        if (pendingRequest) {
            logger.debug(`⏳ Waiting for pending team request ${teamId} (${this.pendingTeamRequests.size} concurrent requests)`);
            return await pendingRequest;
        }

        // ✅ 4. Create new API request and share it with all concurrent requests
        logger.debug(`📡 Fetching team ${teamId} from API (this request will be shared with all concurrent users)`);
        const apiRequestPromise = (async () => {
            try {
                const apiData = await fetchFromApi();
                if (apiData && apiData.length > 0) {
                    const team = apiData[0];
                    await this.cacheTeam(team);
                    
                    // Cache in Redis and memory
                    const cacheEntry: CacheEntry<any> = { data: team, timestamp: Date.now() };
                    await redisCacheService.set(redisKey, cacheEntry, TEAM_MEMORY_CACHE_TTL);
                    this.setBoundedCache(this.teamCache, teamId, cacheEntry);
                    logger.debug(`✅ Team ${teamId} cached (shared for all users)`);
                    return team;
                }
                return null;
            } catch (error) {
                logger.error(`Failed to fetch team ${teamId}:`, error);
                return null;
            } finally {
                // Remove from pending requests after completion
                this.pendingTeamRequests.delete(teamId);
            }
        })();

        // Store the promise so other concurrent requests can wait for it
        this.pendingTeamRequests.set(teamId, apiRequestPromise);

        // Wait for the API request to complete
        return await apiRequestPromise;
    }

    /**
     * Cache team in database
     */
    async cacheTeam(team: TeamFromAPI): Promise<void> {
        try {
            await prisma.cachedTeam.upsert({
                where: { teamId: team.team.id },
                update: {
                    name: team.team.name,
                    code: team.team.code,
                    logo: team.team.logo,
                    country: team.team.country,
                    founded: team.team.founded,
                    venueName: team.venue?.name,
                    venueAddress: team.venue?.address,
                    venueCity: team.venue?.city,
                    venueCapacity: team.venue?.capacity,
                    venueImage: team.venue?.image,
                    fullData: team as any,
                    updatedAt: new Date(),
                },
                create: {
                    teamId: team.team.id,
                    name: team.team.name,
                    code: team.team.code,
                    logo: team.team.logo,
                    country: team.team.country,
                    founded: team.team.founded,
                    venueName: team.venue?.name,
                    venueAddress: team.venue?.address,
                    venueCity: team.venue?.city,
                    venueCapacity: team.venue?.capacity,
                    venueImage: team.venue?.image,
                    fullData: team as any,
                },
            });

            logger.debug(`✅ Cached team ${team.team.id}: ${team.team.name}`);
        } catch (error) {
            logger.error(`Failed to cache team ${team.team.id}:`, error);
        }
    }

    /**
     * Get H2H from cache or API
     */
    async getH2H(
        team1Id: number,
        team2Id: number,
        fetchFromApi: () => Promise<any[]>
    ): Promise<{ summary: any; matches: any[] } | null> {
        const cacheKey = this.getH2HKey(team1Id, team2Id);

        // 1. Check memory cache
        const memoryCached = this.h2hCache.get(cacheKey);
        if (memoryCached && Date.now() - memoryCached.timestamp < MEMORY_CACHE_TTL) {
            logger.debug(`📦 H2H ${cacheKey} from memory cache`);
            return memoryCached.data;
        }

        // 2. Check database
        const [id1, id2] = team1Id < team2Id ? [team1Id, team2Id] : [team2Id, team1Id];
        const dbH2H = await prisma.cachedH2H.findUnique({
            where: {
                team1Id_team2Id: { team1Id: id1, team2Id: id2 },
            },
        });

        if (dbH2H) {
            const h2hData = {
                summary: {
                    totalMatches: dbH2H.totalMatches,
                    team1Wins: dbH2H.team1Wins,
                    team2Wins: dbH2H.team2Wins,
                    draws: dbH2H.draws,
                },
                matches: dbH2H.lastMatches as any[],
            };
            this.setBoundedCache(this.h2hCache, cacheKey, { data: h2hData, timestamp: Date.now() });
            logger.debug(`📦 H2H ${cacheKey} from database`);
            return h2hData;
        }

        // 3. Fetch from API
        logger.debug(`📡 Fetching H2H ${cacheKey} from API`);
        try {
            const apiData = await fetchFromApi();
            if (apiData && apiData.length > 0) {
                await this.cacheH2H(team1Id, team2Id, apiData);

                // Calculate summary
                let team1Wins = 0, team2Wins = 0, draws = 0;
                apiData.forEach((match: any) => {
                    if (match.teams.home.winner === true) {
                        if (match.teams.home.id === team1Id) team1Wins++;
                        else team2Wins++;
                    } else if (match.teams.away.winner === true) {
                        if (match.teams.away.id === team1Id) team1Wins++;
                        else team2Wins++;
                    } else {
                        draws++;
                    }
                });

                const h2hData = {
                    summary: {
                        totalMatches: apiData.length,
                        team1Wins,
                        team2Wins,
                        draws,
                    },
                    matches: apiData,
                };

                this.setBoundedCache(this.h2hCache, cacheKey, { data: h2hData, timestamp: Date.now() });
                return h2hData;
            }
        } catch (error) {
            logger.error(`Failed to fetch H2H ${cacheKey}:`, error);
        }

        return null;
    }

    /**
     * Cache H2H in database
     */
    async cacheH2H(team1Id: number, team2Id: number, matches: any[]): Promise<void> {
        const [id1, id2] = team1Id < team2Id ? [team1Id, team2Id] : [team2Id, team1Id];

        // Calculate summary
        let t1Wins = 0, t2Wins = 0, draws = 0;
        matches.forEach((match: any) => {
            if (match.teams.home.winner === true) {
                if (match.teams.home.id === id1) t1Wins++;
                else t2Wins++;
            } else if (match.teams.away.winner === true) {
                if (match.teams.away.id === id1) t1Wins++;
                else t2Wins++;
            } else {
                draws++;
            }
        });

        try {
            await prisma.cachedH2H.upsert({
                where: {
                    team1Id_team2Id: { team1Id: id1, team2Id: id2 },
                },
                update: {
                    totalMatches: matches.length,
                    team1Wins: t1Wins,
                    team2Wins: t2Wins,
                    draws,
                    lastMatches: matches as any,
                    fullData: matches as any,
                    updatedAt: new Date(),
                },
                create: {
                    team1Id: id1,
                    team2Id: id2,
                    totalMatches: matches.length,
                    team1Wins: t1Wins,
                    team2Wins: t2Wins,
                    draws,
                    lastMatches: matches as any,
                    fullData: matches as any,
                },
            });

            logger.debug(`✅ Cached H2H ${id1} vs ${id2}`);
        } catch (error) {
            logger.error(`Failed to cache H2H:`, error);
        }
    }

    /**
     * Get cache statistics
     */
    getCacheStats() {
        return {
            playersInMemory: this.playerCache.size,
            teamsInMemory: this.teamCache.size,
            h2hInMemory: this.h2hCache.size,
        };
    }
}

export const playerCacheService = new PlayerCacheService();
export { PlayerCacheService, PlayerFromAPI, TeamFromAPI };
