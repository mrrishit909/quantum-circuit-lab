//! The same kernels as packages/domain/src/statevector.ts (`tsKernel`), over amplitudes in this module's linear memory.
//! The worker allocates two f64 buffers (real, imaginary) with `alloc`, copies the state in, calls the kernels, and reads it back.
//! A matrix is 8 f64: [a_re, a_im, b_re, b_im, c_re, c_im, d_re, d_im] for [[a, b], [c, d]].

use std::alloc::{alloc as raw_alloc, dealloc as raw_dealloc, Layout};

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut f64 {
    unsafe { raw_alloc(Layout::array::<f64>(len.max(1)).unwrap()) as *mut f64 }
}

#[no_mangle]
pub extern "C" fn dealloc(ptr: *mut f64, len: usize) {
    unsafe { raw_dealloc(ptr as *mut u8, Layout::array::<f64>(len.max(1)).unwrap()) }
}

#[inline(always)]
unsafe fn mix(re: *mut f64, im: *mut f64, i: usize, j: usize, m: &[f64; 8]) {
    let (xr, xi, yr, yi) = (*re.add(i), *im.add(i), *re.add(j), *im.add(j));
    *re.add(i) = m[0] * xr - m[1] * xi + m[2] * yr - m[3] * yi;
    *im.add(i) = m[0] * xi + m[1] * xr + m[2] * yi + m[3] * yr;
    *re.add(j) = m[4] * xr - m[5] * xi + m[6] * yr - m[7] * yi;
    *im.add(j) = m[4] * xi + m[5] * xr + m[6] * yi + m[7] * yr;
}

/// Apply m to `target` on every basis state whose bits in `controls` are all set.
#[no_mangle]
pub extern "C" fn apply1(re: *mut f64, im: *mut f64, n: u32, target: u32, controls: u32, m: *const f64) {
    let m: [f64; 8] = unsafe { *(m as *const [f64; 8]) };
    let bit = 1usize << target;
    let controls = controls as usize;
    let len = 1usize << n;
    // walk only the indices with the target bit clear: i = high part | low part
    let mut base = 0usize;
    while base < len {
        for low in 0..bit {
            let i = base + low;
            if i & controls == controls {
                unsafe { mix(re, im, i, i | bit, &m) };
            }
        }
        base += bit << 1;
    }
}

/// Apply m to the pair (a=0,b=1 ; a=1,b=0) of qubits a, b: the SWAP family.
#[no_mangle]
pub extern "C" fn apply_pair(re: *mut f64, im: *mut f64, n: u32, a: u32, b: u32, m: *const f64) {
    let m: [f64; 8] = unsafe { *(m as *const [f64; 8]) };
    let (ba, bb) = (1usize << a, 1usize << b);
    for i in 0..(1usize << n) {
        if i & ba == 0 && i & bb != 0 {
            unsafe { mix(re, im, i, (i | ba) & !bb, &m) };
        }
    }
}
