import React, { useRef, useState } from 'react';
import { Camera } from 'lucide-react';
import { processProfileImageFile } from '../utils/imageUtils';
import toast from 'react-hot-toast';

const AVATAR_TONES = [
  'from-blue-500 to-indigo-600',
  'from-emerald-500 to-teal-600',
  'from-violet-500 to-purple-600',
  'from-sky-500 to-blue-600',
  'from-amber-500 to-orange-600',
  'from-rose-500 to-pink-600',
];

export const getAvatarInitials = (name) => {
  const parts = String(name || 'ST')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'ST';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

export const pickAvatarGradient = (seed) => {
  let hash = 0;
  const s = String(seed || '');
  for (let i = 0; i < s.length; i += 1) hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  return AVATAR_TONES[hash % AVATAR_TONES.length];
};

const SIZE_CLASSES = {
  xs: 'w-7 h-7 rounded-lg text-[10px]',
  sm: 'w-9 h-9 rounded-xl text-xs',
  md: 'w-11 h-11 rounded-xl text-xs',
  lg: 'w-14 h-14 rounded-2xl text-sm',
  xl: 'w-20 h-20 rounded-2xl text-lg',
};

const Avatar = ({
  src,
  name,
  seed,
  size = 'md',
  toneClass = '',
  className = '',
  editable = false,
  onPhotoChange,
  uploadTitle = 'Upload profile photo',
}) => {
  const inputRef = useRef(null);
  const [imgError, setImgError] = useState(false);
  const [uploading, setUploading] = useState(false);

  const sizeCls = SIZE_CLASSES[size] || SIZE_CLASSES.md;
  const bgTone = toneClass || `bg-gradient-to-br ${pickAvatarGradient(seed || name)}`;
  const showImage = Boolean(src) && !imgError;

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onPhotoChange) return;
    setUploading(true);
    try {
      const dataUrl = await processProfileImageFile(file);
      setImgError(false);
      await onPhotoChange(dataUrl);
    } catch (err) {
      toast.error(err.message || 'Could not upload photo.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className={`relative inline-flex shrink-0 ${editable ? 'group' : ''} ${className}`}>
      {showImage ? (
        <img
          src={src}
          alt={name || 'Profile photo'}
          onError={() => setImgError(true)}
          className={`${sizeCls} object-cover bg-slate-100 ring-1 ring-black/10 shadow-sm`}
        />
      ) : (
        <div
          className={`${sizeCls} ${bgTone} text-white font-extrabold flex items-center justify-center shadow-sm select-none`}
        >
          {getAvatarInitials(name)}
        </div>
      )}

      {editable && (
        <>
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            disabled={uploading}
            onClick={(e) => {
              e.stopPropagation();
              inputRef.current?.click();
            }}
            title={uploadTitle}
            className="absolute -bottom-1 -right-1 w-6 h-6 rounded-full bg-white text-slate-700 hover:text-blue-600 border border-slate-200 shadow-md flex items-center justify-center transition transform hover:scale-105 disabled:opacity-50"
          >
            <Camera className="w-3 h-3" />
          </button>
        </>
      )}
    </div>
  );
};

export default Avatar;
