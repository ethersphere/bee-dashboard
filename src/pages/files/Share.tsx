import { Bytes } from '@ethersphere/bee-js'
import { Box, Typography } from '@mui/material'
import { saveAs } from 'file-saver'
import JSZip from 'jszip'
import { useSnackbar } from 'notistack'
import { ReactElement, useContext, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'

import { HistoryHeader } from '../../components/HistoryHeader'
import { Loading } from '../../components/Loading'
import TroubleshootConnectionCard from '../../components/TroubleshootConnectionCard'
import { META_FILE_NAME } from '../../constants'
import { Context as BeeContext } from '../../providers/Bee'
import { Context as SettingsContext } from '../../providers/Settings'
import { ROUTES } from '../../routes'
import { tryCatch } from '../../utils/common'
import { determineHistoryName, LocalStorageKeys, putHistory } from '../../utils/localStorage'
import { loadManifest } from '../../utils/manifest'

import { AssetPreview, getType } from './AssetPreview'
import { AssetSummary } from './AssetSummary'
import { AssetSyncing } from './AssetSyncing'
import { DownloadActionBar } from './DownloadActionBar'

export function Share(): ReactElement {
  const { apiUrl, beeApi } = useContext(SettingsContext)
  const { status } = useContext(BeeContext)

  const { hash } = useParams()
  const location = useLocation()
  const fromUpload = Boolean(location.state?.fromUpload)

  const navigate = useNavigate()
  const { enqueueSnackbar } = useSnackbar()

  const [loading, setLoading] = useState(true)
  const [downloading, setDownloading] = useState(false)
  const [swarmEntries, setSwarmEntries] = useState<Record<string, string>>({})
  const [indexDocument, setIndexDocument] = useState<string | null>(null)
  const [notFound, setNotFound] = useState(false)
  const [preview, setPreview] = useState<string | undefined>(undefined)
  const [metadata, setMetadata] = useState<Metadata | undefined>()
  const [rawBytesData, setRawBytesData] = useState<Uint8Array | null>(null)

  const isMountedRef = useRef(true)

  function applyFallbackMetadata(entries: Record<string, string>, indexDocument: string | null) {
    const count = Object.keys(entries).length
    const isVideo = Boolean(indexDocument && /.*\.(mp4|webm|ogv)$/i.test(indexDocument))
    const isAudio = Boolean(indexDocument && /.*\.(mp3|ogg|oga|wav|webm|m4a|aac|flac)$/i.test(indexDocument))
    const isImage = Boolean(indexDocument && /.*\.(jpg|jpeg|png|gif|webp|svg|ico)$/i.test(indexDocument))

    if (isImage || isVideo || isAudio) {
      setPreview(`${apiUrl}/bzz/${hash}`)
    }

    setMetadata({
      hash,
      type: count > 1 ? 'folder' : getType(),
      name: indexDocument || hash || '',
      count,
      isWebsite: Boolean(indexDocument && /.*\.html?$/i.test(indexDocument)),
      isVideo,
      isAudio,
      isImage,
    })
  }

  async function prepare() {
    if (!beeApi || !status.all || !hash) {
      return
    }

    const [manifest] = await tryCatch(() => loadManifest(beeApi, hash))

    if (manifest) {
      const entries = manifest.collectAndMap()
      delete entries[META_FILE_NAME]

      if (!isMountedRef.current) return

      setSwarmEntries(entries)

      const docsMetadata = manifest.getDocsMetadata()
      const indexDocument = docsMetadata.indexDocument

      if (!isMountedRef.current) return

      setIndexDocument(indexDocument)

      const [remoteMetadata] = await tryCatch(() => beeApi.file.download(hash, META_FILE_NAME))

      if (!isMountedRef.current) return

      if (remoteMetadata) {
        const formattedMetadata = remoteMetadata.data.parsePayloadAsJson() as Metadata

        if (formattedMetadata.isVideo || formattedMetadata.isAudio || formattedMetadata.isImage) {
          if (!isMountedRef.current) return
          setPreview(`${apiUrl}/bzz/${hash}`)
        }

        if (!isMountedRef.current) return

        setMetadata({ ...formattedMetadata, hash })
      } else {
        applyFallbackMetadata(entries, indexDocument)
      }

      return
    }

    const [data] = await tryCatch(() => beeApi.data.download(hash))

    if (!isMountedRef.current) return

    if (data) {
      setRawBytesData(data.toUint8Array())
      setSwarmEntries({ [hash]: hash })
      setIndexDocument(null)
      setMetadata({
        hash,
        type: 'application/octet-stream',
        name: hash,
        count: 1,
        isWebsite: false,
        isVideo: false,
        isAudio: false,
        isImage: false,
      })
    } else {
      setNotFound(true)
      enqueueSnackbar('The specified hash does not contain valid content.', { variant: 'error' })
    }
  }

  function onOpen() {
    if (metadata?.isImage) {
      const imgUrl = `${apiUrl}/bzz/${hash}`
      const safeName = (metadata?.name ?? hash).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
      const html = `<!DOCTYPE html><html><head><title>${safeName}</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center"><img src="${imgUrl}" alt="${safeName}" style="max-width:100%;max-height:100vh;object-fit:contain"></body></html>`
      const blob = new Blob([html], { type: 'text/html' })
      const blobUrl = URL.createObjectURL(blob)
      window.open(blobUrl, '_blank', 'noopener,noreferrer')
    } else {
      window.open(`${apiUrl}/bzz/${hash}/`, '_blank', 'noopener,noreferrer')
    }
  }

  function onClose() {
    if (navigate.length > 0) {
      // There is at least one different route in browser history that we can return to
      navigate(-1)
    } else {
      // This is the first page user opened, navigate to upload page instead of going back
      navigate(ROUTES.UPLOAD)
    }
  }

  function onUpdateFeed() {
    if (!hash) {
      // eslint-disable-next-line no-console
      console.error('hash is invalid')

      return
    }

    navigate(ROUTES.ACCOUNT_FEEDS_UPDATE.replace(':hash', hash))
  }

  useEffect(() => {
    isMountedRef.current = true

    return () => {
      isMountedRef.current = false
    }
  }, [])

  useEffect(() => {
    setLoading(true)
    prepare().finally(() => {
      if (!isMountedRef.current) return
      setLoading(false)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hash])

  function downloadFailedWithError(err: unknown) {
    const msg = <span>Error: {err instanceof Error ? err.message : String(err)}</span>
    enqueueSnackbar(msg, { variant: 'error' })
    setDownloading(false)
  }

  async function onDownload() {
    if (!beeApi || !hash) {
      // eslint-disable-next-line no-console
      console.error('hash is invalid')

      return
    }

    putHistory(LocalStorageKeys.downloadHistory, hash, determineHistoryName(hash, indexDocument))
    setDownloading(true)

    if (rawBytesData) {
      const arrayBuffer = new ArrayBuffer(rawBytesData.length)
      new Uint8Array(arrayBuffer).set(rawBytesData)
      const blob = new Blob([arrayBuffer], { type: 'application/octet-stream' })
      saveAs(blob, hash)
      setDownloading(false)

      return
    }

    if (Object.keys(swarmEntries).length === 1) {
      const singleFileName = Object.keys(swarmEntries)[0]
      const singleFileHash = Object.values(swarmEntries)[0]

      let fileData: Bytes
      try {
        fileData = await beeApi.data.download(singleFileHash)
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('Failed to download file: ', err)
        downloadFailedWithError(err)

        return
      }

      const dataArray = fileData.toUint8Array()
      const arrayBuffer = new ArrayBuffer(dataArray.length)
      const view = new Uint8Array(arrayBuffer)
      view.set(dataArray)
      const blob = new Blob([arrayBuffer], { type: metadata?.type || 'application/octet-stream' })
      saveAs(blob, metadata?.name || singleFileName || hash)
    } else {
      const zip = new JSZip()
      for (const [path, hash] of Object.entries(swarmEntries)) {
        try {
          zip.file(path, (await beeApi.data.download(hash)).toUint8Array())
        } catch (err) {
          // eslint-disable-next-line no-console
          console.error('Failed to download files: ', err)
          downloadFailedWithError(err)

          return
        }
      }

      let content: Blob
      try {
        content = await zip.generateAsync({ type: 'blob' })
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('Failed to compress file: ', err)
        downloadFailedWithError(err)

        return
      }

      saveAs(content, hash + '.zip')
    }

    if (!isMountedRef.current) return

    setDownloading(false)
  }

  if (!status.all) return <TroubleshootConnectionCard />

  if (loading) {
    return <Loading />
  }

  if (notFound) {
    return (
      <>
        <HistoryHeader>Not Found</HistoryHeader>
        <Typography>The specified hash is not found.</Typography>
      </>
    )
  }

  return (
    <>
      <Box mb={4}>
        <AssetPreview metadata={metadata} previewUri={preview} />
      </Box>
      <Box mb={4}>
        <AssetSummary isWebsite={metadata?.isWebsite} reference={hash} />
      </Box>
      {fromUpload && (
        <Box mb={4}>
          <AssetSyncing reference={hash} />
        </Box>
      )}
      <DownloadActionBar
        onOpen={onOpen}
        onCancel={onClose}
        onDownload={onDownload}
        onUpdateFeed={onUpdateFeed}
        hasIndexDocument={Boolean(metadata?.isWebsite)}
        isImage={Boolean(metadata?.isImage)}
        loading={downloading}
      />
    </>
  )
}
