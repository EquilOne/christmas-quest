// P-1567 media download helpers: the names the phone saves and how the host
// panel tells photos from videos in the archived list.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  archivedFilename,
  archivedMediaZipUrl,
  formatBytes,
  isArchivedVideo,
  type ArchivedMediaFile,
} from '../src/lib/mediaArchive'

const UUID = '6f1c2a9b-1111-4111-8111-111111111111'

test('archived files get a unique, sortable name from their archive path', () => {
  assert.equal(
    archivedFilename(`archive/2026-12-23T0130Z/evidence/${UUID}/photo.jpg`),
    '2026-12-23T0130Z-6f1c2a9b-photo.jpg'
  )
  assert.equal(
    archivedFilename(`archive/2026-12-23T0130Z/evidence/${UUID}/video`),
    '2026-12-23T0130Z-6f1c2a9b-video'
  )
})

test('two submissions never collide in the phone downloads folder', () => {
  const a = archivedFilename(`archive/2026-12-23T0130Z/evidence/${UUID}/photo.jpg`)
  const b = archivedFilename(
    `archive/2026-12-23T0130Z/evidence/aaaaaaaa-2222-4222-8222-222222222222/photo.jpg`
  )
  assert.notEqual(a, b)
})

test('paths outside the expected shape still produce a usable name', () => {
  assert.equal(archivedFilename('loose-photo.jpg'), 'loose-photo.jpg')
  assert.equal(
    archivedFilename('archive/2026-12-23T0130Z/loose-photo.jpg'),
    '2026-12-23T0130Z-loose-photo.jpg'
  )
  assert.equal(archivedFilename('archive/'), 'media')
})

test('an extensionless video gets a type extension for phone saves', () => {
  const path = `archive/2026-12-23T0130Z/evidence/${UUID}/video`
  assert.equal(archivedFilename(path, 'video/webm'), '2026-12-23T0130Z-6f1c2a9b-video.webm')
  assert.equal(archivedFilename(path, 'video/mp4'), '2026-12-23T0130Z-6f1c2a9b-video.mp4')
  assert.equal(
    archivedFilename(path, 'video/quicktime;codecs=hvc1'),
    '2026-12-23T0130Z-6f1c2a9b-video.mov'
  )
  assert.equal(archivedFilename(path, null), '2026-12-23T0130Z-6f1c2a9b-video')
  assert.equal(
    archivedFilename(`archive/2026-12-23T0130Z/evidence/${UUID}/clip.mp4`, 'video/webm'),
    '2026-12-23T0130Z-6f1c2a9b-clip.mp4',
    'an existing extension wins'
  )
  assert.equal(archivedFilename(path, 'image/jpeg'), '2026-12-23T0130Z-6f1c2a9b-video')
})

test('videos are recognised by content type or extension', () => {
  const video: ArchivedMediaFile = {
    bucket: 'media',
    path: 'archive/2026-12-23T0130Z/evidence/x/video',
    size: 10,
    contentType: 'video/webm',
  }
  assert.equal(isArchivedVideo(video), true)
  assert.equal(
    isArchivedVideo({
      bucket: 'media',
      path: 'archive/2026-12-23T0130Z/evidence/x/clip.MOV',
      contentType: null,
    }),
    true
  )
  assert.equal(
    isArchivedVideo({
      bucket: 'images',
      path: 'archive/2026-12-23T0130Z/evidence/x/photo.jpg',
      contentType: 'image/jpeg',
    }),
    false
  )
})

test('sizes read like a phone file list', () => {
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(2048), '2 kB')
  assert.equal(formatBytes(3 * 1024 * 1024), '3.0 MB')
  assert.equal(formatBytes(null), '')
})

// P-1611: the whole archive is one download, so the panel builds one URL.
test('one URL for the whole archive, on the host-op function', () => {
  assert.equal(
    archivedMediaZipUrl('https://ref.supabase.co', 'archive/2026-12-23T0130Z'),
    'https://ref.supabase.co/functions/v1/host-op?action=media-zip&folder=archive%2F2026-12-23T0130Z'
  )
  assert.equal(
    archivedMediaZipUrl('https://ref.supabase.co/', 'archive/2026-12-23T0130Z'),
    'https://ref.supabase.co/functions/v1/host-op?action=media-zip&folder=archive%2F2026-12-23T0130Z'
  )
})
