import React, { createContext, useContext, useState, ReactNode, useEffect, useMemo, useCallback, useRef } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAuth } from '@clerk/clerk-expo';

// Helper function to get storage keys with user ID
const getStorageKeys = (userId: string | null | undefined) => {
    const suffix = userId ? `_${userId}` : '';
    return {
        UPLOADED_VIDEOS: `@videos_uploaded${suffix}`,
        USER_VIDEO_DATA: `@videos_user_data${suffix}`,
        REEL_COMMENTS: `@videos_comments${suffix}`,
        LIKED_REELS: `@videos_liked${suffix}`,
    };
};

export interface UploadedVideo {
    id: string;
    uri: string;
    thumbnail?: string;
    createdAt: Date;
    isUploading?: boolean;
    uploadProgress?: number;
}

export interface Comment {
    id: string;
    user: {
        id: string;
        name: string;
        avatar?: string;
        verified?: boolean;
        identity?: { badge: { key: string; accent: string } | null } | null;
    };
    text: string;
    timestamp: string;
    likes: number;
    liked: boolean;
}

interface UserVideoData {
    username: string;
    avatar: string | null;
    displayName: string;
}

/** حالة رفع الريلز على مستوى التطبيق (زر الرفع، المودال، إلخ) */
export interface ReelUploadUiState {
    active: boolean;
    progress: number;
    phaseLabel: string;
}

interface VideosContextType {
    uploadedVideos: UploadedVideo[];
    addVideo: (video: UploadedVideo) => void;
    removeVideo: (videoId: string) => void;
    clearVideos: () => Promise<void>;
    userVideoData: UserVideoData | null;
    setUserVideoData: (data: UserVideoData) => void;
    reelComments: Record<string, Comment[]>;
    addComment: (reelId: string, comment: Comment) => void;
    toggleCommentLike: (reelId: string, commentId: string) => void;
    likedReelIds: string[];
    toggleReelLike: (reelId: string) => void;
    isLoaded: boolean;
    reelUploadUi: ReelUploadUiState;
    setReelUploadUi: (patch: Partial<ReelUploadUiState>) => void;
    resetReelUploadUi: () => void;
}

const VideosContext = createContext<VideosContextType | undefined>(undefined);

const DEFAULT_REEL_UPLOAD_UI: ReelUploadUiState = { active: false, progress: 0, phaseLabel: '' };

export function VideosProvider({ children }: { children: ReactNode }) {
    const { userId } = useAuth();
    const [uploadedVideos, setUploadedVideos] = useState<UploadedVideo[]>([]);
    const [userVideoData, setUserVideoDataState] = useState<UserVideoData | null>(null);
    const [reelComments, setReelComments] = useState<Record<string, Comment[]>>({});
    const [likedReelIds, setLikedReelIds] = useState<string[]>([]);
    const [isLoaded, setIsLoaded] = useState(false);
    const [reelUploadUi, setReelUploadUiState] = useState<ReelUploadUiState>(DEFAULT_REEL_UPLOAD_UI);

    // Debounce ref for AsyncStorage writes on like toggle
    const saveLikedDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const saveVideosDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const setReelUploadUi = useCallback((patch: Partial<ReelUploadUiState>) => {
        setReelUploadUiState((prev) => ({ ...prev, ...patch }));
    }, []);

    const resetReelUploadUi = useCallback(() => {
        setReelUploadUiState(DEFAULT_REEL_UPLOAD_UI);
    }, []);

    // Get storage keys based on current user ID
    const storageKeys = useMemo(() => getStorageKeys(userId), [userId]);
    
    // Track previous userId to clear old user's storage
    const prevUserIdRef = React.useRef<string | null | undefined>(userId);

    // Load data from AsyncStorage on mount or when user changes
    useEffect(() => {
        const prevUserId = prevUserIdRef.current;
        
        // If userId changed (not just initial load), clear old user's storage
        if (prevUserId && prevUserId !== userId && userId) {
            const oldStorageKeys = getStorageKeys(prevUserId);
            Promise.all([
                AsyncStorage.removeItem(oldStorageKeys.UPLOADED_VIDEOS),
                AsyncStorage.removeItem(oldStorageKeys.USER_VIDEO_DATA),
                AsyncStorage.removeItem(oldStorageKeys.REEL_COMMENTS),
                AsyncStorage.removeItem(oldStorageKeys.LIKED_REELS),
            ]).catch(error => {
                console.error('Error clearing old user storage:', error);
            });
        }
        
        // Update ref
        prevUserIdRef.current = userId;
        
        if (userId) {
            loadStoredData();
        } else {
            // Clear data if user logs out
            clearAllData();
        }
    }, [userId]);

    const loadStoredData = async () => {
        if (!userId) return;
        
        try {
            const [videosJson, userDataJson, commentsJson, likedJson] = await Promise.all([
                AsyncStorage.getItem(storageKeys.UPLOADED_VIDEOS),
                AsyncStorage.getItem(storageKeys.USER_VIDEO_DATA),
                AsyncStorage.getItem(storageKeys.REEL_COMMENTS),
                AsyncStorage.getItem(storageKeys.LIKED_REELS),
            ]);

            if (videosJson) {
                const videos = JSON.parse(videosJson);
                const kept = (Array.isArray(videos) ? videos : []).filter((v: any) => !v?.isUploading);
                setUploadedVideos(kept.map((v: any) => ({
                    ...v,
                    createdAt: new Date(v.createdAt)
                })));
                if (kept.length !== videos.length) {
                    await AsyncStorage.setItem(storageKeys.UPLOADED_VIDEOS, JSON.stringify(kept));
                }
            }
            if (userDataJson) setUserVideoDataState(JSON.parse(userDataJson));
            if (commentsJson) setReelComments(JSON.parse(commentsJson));
            if (likedJson) setLikedReelIds(JSON.parse(likedJson));
        } catch (error) {
            console.error('Error loading videos data:', error);
        } finally {
            setIsLoaded(true);
        }
    };

    const clearAllData = async () => {
        // Clear state
        setUploadedVideos([]);
        setUserVideoDataState(null);
        setReelComments({});
        setLikedReelIds([]);
        setReelUploadUiState(DEFAULT_REEL_UPLOAD_UI);
        setIsLoaded(true);
        
        // Clear AsyncStorage for current user's keys (if userId exists)
        if (userId) {
            try {
                const keysToClear = getStorageKeys(userId);
                await Promise.all([
                    AsyncStorage.removeItem(keysToClear.UPLOADED_VIDEOS),
                    AsyncStorage.removeItem(keysToClear.USER_VIDEO_DATA),
                    AsyncStorage.removeItem(keysToClear.REEL_COMMENTS),
                    AsyncStorage.removeItem(keysToClear.LIKED_REELS),
                ]);
            } catch (error) {
                console.error('Error clearing VideosContext storage:', error);
            }
        }
    };

    // Save videos to AsyncStorage
    const saveVideos = useCallback(async (videos: UploadedVideo[]) => {
        if (!userId) return;
        try {
            const finished = videos.filter((video) => !video.isUploading);
            await AsyncStorage.setItem(storageKeys.UPLOADED_VIDEOS, JSON.stringify(finished));
        } catch (error) {
            console.error('Error saving videos:', error);
        }
    }, [userId, storageKeys.UPLOADED_VIDEOS]);

    const cancelVideoSave = useCallback(() => {
        if (saveVideosDebounceRef.current) {
            clearTimeout(saveVideosDebounceRef.current);
            saveVideosDebounceRef.current = null;
        }
    }, []);

    // Save user data to AsyncStorage
    const saveUserData = async (data: UserVideoData | null) => {
        if (!userId) return;
        try {
            if (data) {
                await AsyncStorage.setItem(storageKeys.USER_VIDEO_DATA, JSON.stringify(data));
            } else {
                await AsyncStorage.removeItem(storageKeys.USER_VIDEO_DATA);
            }
        } catch (error) {
            console.error('Error saving user data:', error);
        }
    };

    // Save comments to AsyncStorage
    const saveComments = async (comments: Record<string, Comment[]>) => {
        if (!userId) return;
        try {
            await AsyncStorage.setItem(storageKeys.REEL_COMMENTS, JSON.stringify(comments));
        } catch (error) {
            console.error('Error saving comments:', error);
        }
    };

    // Save liked reels to AsyncStorage — debounced to avoid I/O on every tap
    const saveLikedReels = useCallback((liked: string[]) => {
        if (!userId) return;
        if (saveLikedDebounceRef.current) clearTimeout(saveLikedDebounceRef.current);
        saveLikedDebounceRef.current = setTimeout(async () => {
            try {
                await AsyncStorage.setItem(storageKeys.LIKED_REELS, JSON.stringify(liked));
            } catch (error) {
                console.error('Error saving liked reels:', error);
            }
        }, 2000); // Write at most once every 2 seconds
    }, [userId, storageKeys.LIKED_REELS]);

    const addVideo = useCallback((video: UploadedVideo) => {
        setUploadedVideos(prev => {
            const existingIndex = prev.findIndex(v => v.id === video.id);
            if (existingIndex !== -1) {
                const existing = prev[existingIndex];
                if (
                    video.isUploading &&
                    existing.uploadProgress !== undefined &&
                    video.uploadProgress !== undefined &&
                    Math.round(existing.uploadProgress) === Math.round(video.uploadProgress)
                ) {
                    return prev;
                }
                const newVideos = [...prev];
                newVideos[existingIndex] = video;
                if (!video.isUploading) {
                    cancelVideoSave();
                    void saveVideos(newVideos);
                }
                return newVideos;
            }
            const newVideos = [video, ...prev];
            if (!video.isUploading) void saveVideos(newVideos);
            return newVideos;
        });
    }, [cancelVideoSave, saveVideos]);

    const removeVideo = useCallback((videoId: string) => {
        cancelVideoSave();
        setUploadedVideos(prev => {
            const newVideos = prev.filter(v => v.id !== videoId);
            void saveVideos(newVideos);
            return newVideos;
        });
    }, [cancelVideoSave, saveVideos]);

    const clearVideos = async () => {
        setUploadedVideos([]);
        setUserVideoDataState(null);
        setReelComments({});
        setLikedReelIds([]);
        if (userId) {
            try {
                await Promise.all([
                    AsyncStorage.removeItem(storageKeys.UPLOADED_VIDEOS),
                    AsyncStorage.removeItem(storageKeys.USER_VIDEO_DATA),
                    AsyncStorage.removeItem(storageKeys.REEL_COMMENTS),
                    AsyncStorage.removeItem(storageKeys.LIKED_REELS),
                ]);
            } catch (error) {
                console.error('Error clearing videos data:', error);
            }
        }
    };

    const setUserVideoData = (data: UserVideoData) => {
        setUserVideoDataState(data);
        saveUserData(data);
    };

    const addComment = (reelId: string, comment: Comment) => {
        setReelComments(prev => {
            const newComments = {
                ...prev,
                [reelId]: [...(prev[reelId] || []), comment]
            };
            saveComments(newComments);
            return newComments;
        });
    };

    const toggleCommentLike = (reelId: string, commentId: string) => {
        setReelComments(prev => {
            const newComments = {
                ...prev,
                [reelId]: (prev[reelId] || []).map(comment =>
                    comment.id === commentId
                        ? {
                            ...comment,
                            liked: !comment.liked,
                            likes: comment.liked ? comment.likes - 1 : comment.likes + 1
                        }
                        : comment
                )
            };
            saveComments(newComments);
            return newComments;
        });
    };

    const toggleReelLike = (reelId: string) => {
        setLikedReelIds(prev => {
            const newLiked = prev.includes(reelId)
                ? prev.filter(id => id !== reelId)
                : [...prev, reelId];
            saveLikedReels(newLiked);
            return newLiked;
        });
    };

    const contextValue = useMemo(
        () => ({
            uploadedVideos,
            addVideo,
            removeVideo,
            clearVideos,
            userVideoData,
            setUserVideoData,
            reelComments,
            addComment,
            toggleCommentLike,
            likedReelIds,
            toggleReelLike,
            isLoaded,
            reelUploadUi,
            setReelUploadUi,
            resetReelUploadUi,
        }),
        [
            uploadedVideos,
            addVideo,
            removeVideo,
            clearVideos,
            userVideoData,
            setUserVideoData,
            reelComments,
            addComment,
            toggleCommentLike,
            likedReelIds,
            toggleReelLike,
            isLoaded,
            reelUploadUi,
            setReelUploadUi,
            resetReelUploadUi,
        ],
    );

    return (
        <VideosContext.Provider value={contextValue}>
            {children}
        </VideosContext.Provider>
    );
}

export function useVideos() {
    const context = useContext(VideosContext);
    if (context === undefined) {
        throw new Error('useVideos must be used within a VideosProvider');
    }
    return context;
}

export function useOptionalVideos() {
    return useContext(VideosContext);
}
