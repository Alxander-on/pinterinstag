import React, { useEffect, useState, useCallback, useRef } from 'react';
import { StatusBar } from 'expo-status-bar';
import {
  StyleSheet,
  Text,
  View,
  FlatList,
  Image,
  TouchableOpacity,
  SafeAreaView,
  ActivityIndicator,
  Alert,
  Dimensions,
  ScrollView,
  Animated,
  Modal,
  Pressable,
} from 'react-native';
import * as FileSystem from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { Ionicons, Feather } from '@expo/vector-icons';

const OLIVE = '#6B8E23';

type Post = {
  id: string;
  author: string;
  image: string;
  liked?: boolean;
};

const API_BASE = Platform.select({
  web: 'http://localhost:3012',
  default: 'http://localhost:3012', // Si pruebas en dispositivo, reemplaza por la IP de tu máquina
});

const { width } = Dimensions.get('window');

export default function App() {
  const [posts, setPosts] = useState<Post[]>([]);
  const [loading, setLoading] = useState(false);
  const [screen, setScreen] = useState<'feed' | 'likes' | 'downloads'>('feed');
  const [downloaded, setDownloaded] = useState<any[]>([]);
  const [progressMap, setProgressMap] = useState<Record<string, number>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [previewVisible, setPreviewVisible] = useState(false);
  const [previewUri, setPreviewUri] = useState<string | null>(null);
  const [moodOn, setMoodOn] = useState(false);
  const scaleMap = useRef<Record<string, Animated.Value>>({}).current;

  useEffect(() => {
    loadFromServer();
    refreshDownloads();
  }, []);

  useEffect(() => {
    // refresh downloads when returning to downloads screen
    if (screen === 'downloads') refreshDownloads();
  }, [screen]);

  const loadFromServer = async () => {
    try {
      setLoading(true);
      const res = await fetch(`${API_BASE}/posts`);
      const data = await res.json();
      const normalized: Post[] = data.map((p: any) => ({
        id: p.id,
        author: p.author,
        image: p.image,
        liked: p.likes && p.likes.length > 0,
      }));
      setPosts(normalized);
      const liked = normalized.filter((x) => x.liked).map((x) => x.id);
      await AsyncStorage.setItem('likedPosts', JSON.stringify(liked));
    } catch (e) {
      console.warn('Error cargando posts', e);
      // fallback local
      const fallback: Post[] = [];
      for (let i = 1; i <= 100; i++) {
        fallback.push({ id: `post-${i}`, author: `usuario_${i}`, image: `https://picsum.photos/seed/${i}/600/600`, liked: false });
      }
      setPosts(fallback);
    } finally {
      setLoading(false);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await loadFromServer();
    setRefreshing(false);
  };

  const toggleLike = async (id: string) => {
    // optimistic UI
    setPosts((prev) => prev.map((p) => (p.id === id ? { ...p, liked: !p.liked } : p)));
    try {
      const post = posts.find((p) => p.id === id);
      if (!post) return;
      if (!post.liked) {
        await fetch(`${API_BASE}/posts/like`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ postId: id }) });
      } else {
        await fetch(`${API_BASE}/posts/like/${id}`, { method: 'DELETE' });
      }
      // update persisted likes
      const raw = await AsyncStorage.getItem('likedPosts');
      let likedIds: string[] = raw ? JSON.parse(raw) : [];
      if (!post.liked) likedIds = Array.from(new Set([...likedIds, id]));
      else likedIds = likedIds.filter((x) => x !== id);
      await AsyncStorage.setItem('likedPosts', JSON.stringify(likedIds));
    } catch (e) {
      console.warn('Error sincronizando like con servidor', e);
    }
  };

  const requestAndSaveImage = async (uri: string) => {
    setLoading(true);
    const filename = uri.split('/').pop() || `img_${Date.now()}.jpg`;
    const recordId = `dl_${Date.now()}`;
    try {
      if (Platform.OS === 'web') {
        // web: fetch blob and trigger browser download
        const res = await fetch(uri);
        if (!res.ok) throw new Error('Error descargando');
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();

        // store record
        const rec = { id: recordId, filename, original: uri, localUri: url, platform: 'web', timestamp: Date.now() };
        const raw = (await AsyncStorage.getItem('downloads')) || '[]';
        const arr = JSON.parse(raw);
        arr.unshift(rec);
        await AsyncStorage.setItem('downloads', JSON.stringify(arr));
        setDownloaded(arr);
        Alert.alert('Descargado', 'Imagen guardada en la carpeta de descargas');
      } else {
        // native: FileSystem + MediaLibrary with progress
        const perm = await MediaLibrary.requestPermissionsAsync();
        if (perm.status !== 'granted') {
          Alert.alert('Permiso denegado', 'Permiso para acceder a la galería denegado');
          setLoading(false);
          return;
        }

        const fileUri = FileSystem.cacheDirectory + filename;
        const callback = (downloadProgress: { totalBytesWritten: number; totalBytesExpectedToWrite: number }) => {
          const percent = Math.round((downloadProgress.totalBytesWritten / Math.max(downloadProgress.totalBytesExpectedToWrite, 1)) * 100);
          setProgressMap((p) => ({ ...p, [uri]: percent }));
        };

        const downloadResumable = FileSystem.createDownloadResumable(uri, fileUri, {}, callback);
        const result = await downloadResumable.downloadAsync();
        const savedUri = result.uri || fileUri;
        const asset = await MediaLibrary.createAssetAsync(savedUri);
        await MediaLibrary.createAlbumAsync('InstClone', asset, false).catch(() => {});

        const rec = { id: recordId, filename, original: uri, localUri: asset.uri, assetId: asset.id, platform: 'native', timestamp: Date.now() };
        const raw = (await AsyncStorage.getItem('downloads')) || '[]';
        const arr = JSON.parse(raw);
        arr.unshift(rec);
        await AsyncStorage.setItem('downloads', JSON.stringify(arr));
        setDownloaded(arr);
        Alert.alert('Descargado', 'Imagen guardada en la galería');
        // limpiar progreso
        setProgressMap((p) => {
          const copy = { ...p };
          delete copy[uri];
          return copy;
        });
      }
    } catch (e) {
      console.warn('download error', e);
      Alert.alert('Error', 'No se pudo descargar la imagen');
      setProgressMap((p) => {
        const copy = { ...p };
        delete copy[uri];
        return copy;
      });
    } finally {
      setLoading(false);
    }
  };

  const refreshDownloads = async () => {
    try {
      const raw = (await AsyncStorage.getItem('downloads')) || '[]';
      const arr = JSON.parse(raw);
      setDownloaded(arr || []);
    } catch (e) {
      console.warn('Error leyendo descargas', e);
      setDownloaded([]);
    }
  };

  const openPreview = (uri: string) => {
    setPreviewUri(uri);
    setPreviewVisible(true);
  };

  const animatePressIn = (id: string) => {
    if (!scaleMap[id]) scaleMap[id] = new Animated.Value(1);
    Animated.spring(scaleMap[id], { toValue: 0.97, useNativeDriver: true }).start();
  };

  const animatePressOut = (id: string) => {
    if (!scaleMap[id]) scaleMap[id] = new Animated.Value(1);
    Animated.spring(scaleMap[id], { toValue: 1, friction: 5, useNativeDriver: true }).start();
  };

  const FeedScreen = () => (
    <View style={{ flex: 1 }}>
      <FlatList
        data={posts}
        keyExtractor={(item) => item.id}
        refreshing={refreshing}
        onRefresh={onRefresh}
        initialNumToRender={6}
        maxToRenderPerBatch={12}
        numColumns={2}
        columnWrapperStyle={{ justifyContent: 'space-between', paddingHorizontal: 12 }}
        renderItem={({ item }) => {
          const cardWidth = (width - 36) / 2;
          const imgSize = Math.round(cardWidth - 12);
          if (!scaleMap[item.id]) scaleMap[item.id] = new Animated.Value(1);
          return (
            <Animated.View style={[styles.card, { width: cardWidth, transform: [{ scale: scaleMap[item.id] }] }]}>
              <Pressable
                onPressIn={() => animatePressIn(item.id)}
                onPressOut={() => animatePressOut(item.id)}
                onPress={() => openPreview(item.image)}
                style={{ alignItems: 'center' }}
              >
                <View style={styles.imageFrame}>
                  <View style={[styles.imageWrapper, { borderRadius: 14 }]}>
                    <Image
                      source={{ uri: item.image }}
                      style={[styles.cardImage, { width: imgSize, height: imgSize }]}
                    />
                  </View>

                  <View style={styles.bulbWrap} pointerEvents="none">
                    <Ionicons name="bulb" size={16} color="#f6f9e6" />
                    <View style={styles.bulbGlow} />
                  </View>
                </View>
              </Pressable>

              <View style={styles.footerBar}>
                <View style={styles.footerLeft}>
                  <Text style={styles.footerAuthor}>{item.author}</Text>
                </View>
                <View style={styles.footerRight}>
                  <TouchableOpacity onPress={() => toggleLike(item.id)} style={styles.footerButton}>
                    <Ionicons name={item.liked ? 'heart' : 'heart-outline'} size={18} color={item.liked ? '#ff6b81' : '#fff'} />
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => requestAndSaveImage(item.image)} style={styles.footerButton}>
                    <Feather name="download" size={18} color="#fff" />
                  </TouchableOpacity>
                </View>
              </View>

              {progressMap[item.image] !== undefined && (
                <View style={styles.progressContainer}>
                  <View style={[styles.progressBar, { width: `${progressMap[item.image]}%` }]} />
                  <Text style={styles.progressText}>{progressMap[item.image]}%</Text>
                </View>
              )}
            </Animated.View>
          );
        }}
      />
    </View>
  );

  const LikesScreen = () => {
    const liked = posts.filter((p) => p.liked);
    return (
      <ScrollView contentContainerStyle={{ padding: 12 }}>
        <Text style={{ color: '#fff', fontSize: 18, fontWeight: '700', marginBottom: 12 }}>Tus favoritos</Text>
        {liked.length === 0 ? (
          <Text style={{ textAlign: 'center', marginTop: 24, color: '#9ca3af' }}>No tienes publicaciones con like todavía.</Text>
        ) : (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' }}>
            {liked.map((item) => (
              <View key={item.id} style={[styles.card, { width: (width - 48) / 2 }]}>
                <Image source={{ uri: item.image }} style={[styles.cardImage, { width: (width - 48) / 2, height: 200 }]} />
                <View style={styles.footerBar}>
                  <View style={styles.footerLeft}>
                    <Text style={styles.footerAuthor}>{item.author}</Text>
                  </View>
                  <View style={styles.footerRight}>
                    <TouchableOpacity onPress={() => toggleLike(item.id)} style={styles.footerButton}>
                      <Text style={[styles.footerBtnText, { color: '#ff6b81' }]}>❤️</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => requestAndSaveImage(item.image)} style={styles.footerButton}>
                      <Text style={styles.footerBtnText}>⬇️</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    );
  };

  const removeDownload = async (id: string) => {
    try {
      const raw = (await AsyncStorage.getItem('downloads')) || '[]';
      const arr = JSON.parse(raw);
      const rec = arr.find((r: any) => r.id === id);
      if (rec) {
        if (rec.platform === 'native' && rec.assetId) {
          try {
            await MediaLibrary.deleteAssetsAsync([rec.assetId]);
          } catch (e) {
            console.warn('delete asset failed', e);
          }
        }
        if (rec.platform === 'web' && rec.localUri) {
          try {
            URL.revokeObjectURL(rec.localUri);
          } catch (e) {
            // ignore
          }
        }
      }
      const remaining = arr.filter((r: any) => r.id !== id);
      await AsyncStorage.setItem('downloads', JSON.stringify(remaining));
      setDownloaded(remaining);
    } catch (e) {
      console.warn('remove download', e);
    }
  };

  const DownloadsScreen = () => (
    <ScrollView contentContainerStyle={{ padding: 12 }}>
      <Text style={{ color: '#fff', fontSize: 18, fontWeight: '700', marginBottom: 12 }}>Descargas</Text>
      {downloaded.length === 0 ? (
        <Text style={{ textAlign: 'center', marginTop: 24, color: '#9ca3af' }}>No hay imágenes descargadas aún.</Text>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' }}>
          {downloaded.map((rec) => (
            <TouchableOpacity
              key={rec.id}
              onPress={() => {
                if (rec.platform === 'web' && rec.localUri) window.open(rec.localUri, '_blank');
              }}
              onLongPress={() => {
                Alert.alert('Eliminar', '¿Eliminar esta descarga del registro?', [
                  { text: 'Cancelar', style: 'cancel' },
                  { text: 'Eliminar', style: 'destructive', onPress: () => removeDownload(rec.id) },
                ]);
              }}
              style={{ marginBottom: 12 }}
            >
              <Image source={{ uri: rec.localUri }} style={[styles.gridImage, { borderWidth: 1, borderColor: '#111827' }]} />
              <View style={{ paddingHorizontal: 6, paddingVertical: 8 }}>
                <Text style={{ color: '#e5e7eb', fontSize: 12 }}>{rec.filename}</Text>
                <Text style={{ color: '#9ca3af', fontSize: 11 }}>{new Date(rec.timestamp).toLocaleString()}</Text>
              </View>
            </TouchableOpacity>
          ))}
        </View>
      )}
    </ScrollView>
  );

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="light" />
      <View style={styles.headerBar}>
        <View>
          <Text style={styles.headerTitle}>InstClone</Text>
          <Text style={styles.headerSubtitle}>Belleza en cada detalle</Text>
        </View>

        <TouchableOpacity style={styles.headerRight} onPress={() => setMoodOn((v) => !v)}>
          <Ionicons name={moodOn ? 'bulb' : 'bulb-outline'} size={20} color={moodOn ? OLIVE : '#9ca3af'} />
        </TouchableOpacity>
      </View>

      {moodOn && <View style={styles.moodOverlay} pointerEvents="none" />}

      <View style={{ flex: 1 }}>{screen === 'feed' ? <FeedScreen /> : screen === 'likes' ? <LikesScreen /> : <DownloadsScreen />}</View>

      <View style={styles.tabBar}>
        <TouchableOpacity style={styles.tabButton} onPress={() => setScreen('feed')}>
          <Text style={screen === 'feed' ? styles.tabActive : styles.tabLabel}>Feed</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.tabButton} onPress={() => setScreen('likes')}>
          <Text style={screen === 'likes' ? styles.tabActive : styles.tabLabel}>Likes</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.tabButton} onPress={() => setScreen('downloads')}>
          <Text style={screen === 'downloads' ? styles.tabActive : styles.tabLabel}>Descargas</Text>
        </TouchableOpacity>
      </View>

      {loading && (
        <View style={styles.loading}>
          <ActivityIndicator size="large" />
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  headerBar: { height: 64, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1, borderBottomColor: '#0f1724', backgroundColor: '#000', flexDirection: 'row' },
  headerTitle: { fontSize: 20, fontWeight: '800', color: '#fff' },
  headerSubtitle: { fontSize: 11, color: '#9ca3af', marginTop: 2 },
  headerRight: { padding: 8, borderRadius: 10, backgroundColor: 'rgba(255,255,255,0.02)' },
  card: { backgroundColor: '#0b1220', margin: 8, borderRadius: 12, overflow: 'hidden', elevation: 2, borderWidth: 1, borderColor: '#111827' },
  cardHeader: { flexDirection: 'row', alignItems: 'center', padding: 12 },
  avatar: { width: 34, height: 34, borderRadius: 17, backgroundColor: '#1f2937', marginRight: 8 },
  author: { fontWeight: '600', color: '#fff' },
  cardImage: { backgroundColor: '#111827', resizeMode: 'cover', borderRadius: 8 },
  cardFooter: { flexDirection: 'row', justifyContent: 'space-between', padding: 12 },
  likeButton: {},
  downloadButton: {},
  cardSmall: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#0f1724', padding: 8, borderRadius: 8, marginBottom: 8, borderWidth: 1, borderColor: '#111827' },
  thumb: { width: 90, height: 90, borderRadius: 8 },
  tabBar: { height: 64, flexDirection: 'row', borderTopWidth: 1, borderTopColor: '#111827', backgroundColor: '#000' },
  tabButton: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  tabLabel: { color: '#9ca3af' },
  tabActive: { color: '#fff', fontWeight: '700' },
  gridImage: { width: (width - 48) / 3, height: (width - 48) / 3, marginBottom: 12, borderRadius: 8 },
  loading: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'center', alignItems: 'center', zIndex: 10 },
  progressContainer: { height: 20, marginHorizontal: 12, marginBottom: 12, backgroundColor: '#0b1220', borderRadius: 8, overflow: 'hidden', justifyContent: 'center' },
  progressBar: { height: '100%', backgroundColor: '#22c55e' },
  progressText: { position: 'absolute', alignSelf: 'center', fontSize: 12, color: '#fff', fontWeight: '600' },
  footerBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 10, paddingVertical: 8, backgroundColor: 'rgba(10,12,20,0.6)' },
  footerLeft: { flex: 1 },
  footerRight: { flexDirection: 'row', alignItems: 'center' },
  footerAuthor: { color: '#e5e7eb', fontWeight: '600' },
  footerButton: { paddingHorizontal: 8 },
  footerBtnText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  /* New visual styles */
  imageFrame: { position: 'relative', alignItems: 'center', justifyContent: 'center', marginTop: 8, marginBottom: 6 },
  imageWrapper: { padding: 6, backgroundColor: OLIVE, borderRadius: 14, shadowColor: OLIVE, shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.18, shadowRadius: 12, elevation: 6 },
  bulbWrap: { position: 'absolute', top: 8, right: 8, width: 34, height: 34, borderRadius: 17, backgroundColor: 'rgba(255,255,255,0.03)', alignItems: 'center', justifyContent: 'center' },
  bulbGlow: { position: 'absolute', width: 44, height: 44, borderRadius: 22, backgroundColor: OLIVE, opacity: 0.06, top: -5, right: -5 },
  moodOverlay: { position: 'absolute', left: 0, right: 0, top: 64, bottom: 64, backgroundColor: 'rgba(112,142,35,0.04)', zIndex: 1 },
});
